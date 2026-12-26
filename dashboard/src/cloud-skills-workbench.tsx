import { useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import { ArrowLeft, Braces, Copy, Download, FileArchive, FileText, FolderOpen, Menu, Pencil, Plus, RefreshCw, Terminal, Trash2, Upload } from 'lucide-react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import { matchesCloudSkill, normalizeCloudSkillSlug, parseSkillFrontmatterClient, syncSkillFrontmatterClient, validCloudSkillSlug } from './cloud-skill-contract'
import type { CloudSkillDetail, CloudSkillFileEntry, CloudSkillLimits, CloudSkillSummary, CloudSkillWriteInput, OfficialSkillUpdate, ParsedCloudSkillZip } from './cloud-skill-contract'
import { makeFolderDraft, normalizeSkillFilePath, readSkillFiles, skillEntryPath, skillTextFile, validateSkillPackage, verifySkillEntry } from './cloud-skill-files'
import { canCreateProjectSession, encodeFileToBase64, formatAttachmentSize } from './composer-helpers'
import { ConfigurationContentEditor } from './configuration-content-editor'
import type { SavedSyncReceipt } from './resource-sync'
import { SkillNativeSync } from './skill-native-sync'
import { FormField, SwitchControl } from './form-controls'
import { SelectControl } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import type { Machine, Project } from './types'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, Tooltip } from './ui'
import { Input, UIButton } from '@/components/ui'
import { errorMessage } from './use-platform'
import './cloud-skills-workbench.css'

type Props = {
  api: PlatformApi
  active?: boolean
  machines?: Machine[]
  skills: readonly CloudSkillSummary[]
  limits?: CloudSkillLimits
  listError?: string | null
  onRetryList?: () => void
  filter?: string
  projects?: readonly Project[]
  selectedId?: string
  onSelect: (id?: string, discard?: boolean) => void
  onSaved: (skill: CloudSkillDetail) => void
  onSkillsReplaced?: (skills: CloudSkillSummary[]) => void
  onDeleted: (id: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
  onCreatingChange?: (creating: boolean) => void
  onOpenNavigation?: () => void
}

type SkillDraft = ParsedCloudSkillZip & { projectId: string }
type RunAction = <T>(action: (signal: AbortSignal) => Promise<T>) => Promise<T | undefined>
type DetailState = { id: string; skill?: CloudSkillDetail; error?: string }
const noProjects: readonly Project[] = []
const directoryInput = { webkitdirectory: '' }
const shortDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

function canFollowOfficial(skill: CloudSkillDetail) {
  return skill.canFollowOfficial === true && skill.canEdit && skill.scope === 'personal' &&
    !skill.projectId && !skill.official && !skill.storageBinding && !skill.integrationKey
}

function hasExternalSource(skill: CloudSkillSummary) {
  return skill.official?.externalSource ?? Boolean(skill.official?.repo)
}

function toDraft(source?: ParsedCloudSkillZip | CloudSkillDetail): SkillDraft {
  return {
    name: source?.name ?? '',
    slug: source?.slug ?? '',
    description: source?.description ?? '',
    projectId: source && 'scope' in source ? source.projectId ?? '' : '',
    files: source?.files ?? [skillTextFile(skillEntryPath, '')],
  }
}

function writeInput(draft: SkillDraft, limits: CloudSkillLimits): CloudSkillWriteInput {
  const { slug, projectId } = draft
  const name = draft.name.trim()
  const description = draft.description.trim().replace(/\s+/g, ' ')
  if (!name) throw new Error('请输入 Skill 名称。')
  if (!validCloudSkillSlug(slug)) throw new Error('调用指令须为 1–64 个小写字母、数字或连字符，首尾须为字母或数字。')
  if (!description) throw new Error('请输入用途简介。')
  const entry = verifySkillEntry(draft.files)
  const content = syncSkillFrontmatterClient(entry.content.replace(/^\uFEFF/, ''), slug, description)
  const files = draft.files.map(file => file.path === skillEntryPath ? skillTextFile(file.path, content, Boolean(file.executable)) : file)
  validateSkillPackage(files, limits)
  return {
    name, slug, description, projectId,
    files: files.map(file => {
      const executable = Boolean(file.executable)
      if (file.isText && typeof file.content === 'string' && !file.content.includes('\0')) {
        return { path: file.path, content: file.content, executable }
      }
      if (!file.isText && typeof file.contentBase64 === 'string') return { path: file.path, contentBase64: file.contentBase64, executable }
      throw new Error('文件「' + file.path + '」的内容无效。文本必须为不含 NUL 的 UTF-8。')
    }),
  }
}

async function parseZip(api: PlatformApi, file: File, limits: CloudSkillLimits, signal: AbortSignal) {
  if (!/\.zip$/i.test(file.name)) throw new Error('请选择 .zip 文件。')
  if (file.size > limits.maxBundleBytes) throw new Error('压缩包不能超过 ' + formatAttachmentSize(limits.maxBundleBytes) + '。')
  const base64 = await encodeFileToBase64(file)
  signal.throwIfAborted()
  const result = await api.parseCloudSkillZip(base64, signal)
  validateSkillPackage(result.files, limits)
  verifySkillEntry(result.files)
  return result
}

function SkillIconAction({ label, hint = label, children, disabled, onClick }: {
  label: string; hint?: string; children: ReactNode; disabled?: boolean; onClick: () => void
}) {
  return <Tooltip content={hint}>
    <Button variant="quiet" size="sm" className="icon-button" aria-label={label} disabled={disabled} onClick={onClick}>{children}</Button>
  </Tooltip>
}

function SkillLibrary({ skills, filter, busy, open, copy, download, remove }: {
  skills: readonly CloudSkillSummary[]
  filter: string
  busy: boolean
  open: (id: string) => void
  copy: (slug: string) => void
  download: (skill: CloudSkillSummary) => void
  remove: (skill: CloudSkillSummary) => void
}) {
  const filtered = skills.filter(skill => matchesCloudSkill(skill, filter))
  return <>
    {(['personal', 'project'] as const).map(scope => {
      const title = scope === 'personal' ? '个人云端 Skill' : '项目共享 Skill'
      const entries = filtered.filter(skill => skill.scope === scope)
      return <section className="cloud-skill-group" aria-label={title} key={scope}>
        <div className="cloud-skill-section-head">
          <h2>{title}</h2>
        </div>
        {entries.length ? <div className="cloud-skill-grid">
          {entries.map(skill => {
            const updated = new Date(skill.updatedAt)
            return <article className="cloud-skill-card" key={skill.id}>
              <div className="cloud-skill-card-heading">
                <h3><button type="button" disabled={busy} onClick={() => open(skill.id)}>{skill.name}</button></h3>
                <Tooltip content="复制调用指令">
                  <button type="button" className="cloud-skill-command" aria-label={'复制 $' + skill.slug} onClick={() => copy(skill.slug)}>
                    <span>{'$' + skill.slug}</span><Copy size={12} aria-hidden="true" />
                  </button>
                </Tooltip>
              </div>
              {scope === 'project' || skill.official ? <div className="cloud-skill-badges">
                {scope === 'project' ? <>
                  <span className="cloud-skill-badge cloud-skill-badge-accent">{skill.projectName || '项目共享'}</span>
                  <span className="cloud-skill-badge">{skill.canEdit ? '可编辑' : '只读'}</span>
                </> : null}
                {skill.official ? <>
                  <span className="cloud-skill-badge cloud-skill-badge-accent">官方内置</span>
                  {!skill.official.syncToNode ? <span className="cloud-skill-badge">已停用</span> : null}
                  {skill.official.locallyModified ? <span className="cloud-skill-badge">已自定义</span> : null}
                  {skill.official.updateAvailable ? <span className="cloud-skill-badge cloud-skill-badge-accent">有更新</span> : null}
                </> : null}
              </div> : null}
              {skill.description
                ? <Tooltip content={skill.description}><p className="cloud-skill-description" tabIndex={0}>{skill.description}</p></Tooltip>
                : <p className="cloud-skill-description cloud-skill-muted">尚未填写用途简介</p>}
              <div className="cloud-skill-card-footer">
                <div className="cloud-skill-badges">
                  <span className="cloud-skill-badge">{skill.fileCount} 个文件</span>
                  {skill.hasScripts ? <span className="cloud-skill-badge cloud-skill-badge-accent"><Terminal size={12} aria-hidden="true" />含脚本</span> : null}
                  <span>{formatAttachmentSize(skill.size)}</span>
                  <time dateTime={skill.updatedAt}>{Number.isNaN(updated.valueOf()) ? skill.updatedAt : shortDate.format(updated)}</time>
                </div>
                <div className="cloud-skill-actions">
                  <SkillIconAction label={(skill.canEdit ? '编辑 ' : '查看 ') + skill.name} disabled={busy} onClick={() => open(skill.id)}>
                    {skill.canEdit ? <Pencil size={14} aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />}
                  </SkillIconAction>
                  <SkillIconAction label={'导出 ' + skill.name + ' .zip'} disabled={busy} onClick={() => download(skill)}><Download size={14} aria-hidden="true" /></SkillIconAction>
                  {skill.canEdit && !skill.official?.protected ? <SkillIconAction label={'删除 ' + skill.name} disabled={busy} onClick={() => remove(skill)}><Trash2 size={14} aria-hidden="true" /></SkillIconAction> : null}
                </div>
              </div>
            </article>
          })}
        </div> : <div className="cloud-skill-empty-panel">{filter.trim() ? '没有匹配的 Skill。' : '暂无' + title + '。'}</div>}
      </section>
    })}
  </>
}

export function CloudSkillWorkbench(props: Props) {
  return <EnsureToastProvider><CloudSkillWorkbenchContent {...props} /></EnsureToastProvider>
}

function CloudSkillWorkbenchContent({
  api, active = true, machines = [], skills, limits, listError, onRetryList, filter = '', projects = noProjects, selectedId,
  onSelect, onSaved, onSkillsReplaced, onDeleted, onDirtyChange, onBusyChange, onCreatingChange, onOpenNavigation,
}: Props) {
  const toast = useToast()
  const [detailState, setDetailState] = useState<DetailState | null>(null)
  const [retry, setRetry] = useState(0)
  const [newDraft, setNewDraft] = useState<ParsedCloudSkillZip | 'empty' | null>(null)
  const [dirty, setDirty] = useState(false)
  const [working, setBusy] = useState(false)
  const [syncPending, setSyncPending] = useState(false)
  const [receipts, setReceipts] = useState<Record<string, SavedSyncReceipt>>({})
  const busy = working || syncPending
  const [error, setError] = useState<string | null>(null)
  const [discard, setDiscard] = useState(false)
  const [deleting, setDeleting] = useState<CloudSkillSummary | null>(null)
  const operation = useRef<AbortController | null>(null)
  const justCreated = useRef<CloudSkillDetail | null>(null)
  const folder = useRef<HTMLInputElement>(null)
  const zip = useRef<HTMLInputElement>(null)
  const identity = api.identityKey
  const creating = !selectedId && newDraft !== null
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])
  useEffect(() => { onCreatingChange?.(creating) }, [creating, onCreatingChange])
  useEffect(() => () => onCreatingChange?.(false), [onCreatingChange])
  useEffect(() => () => { operation.current?.abort() }, [api, identity])

  useEffect(() => {
    setError(null)
    setDiscard(false)
    setDeleting(null)
    if (!selectedId) {
      setDetailState(null)
      return
    }
    const created = justCreated.current
    justCreated.current = null
    if (created?.id === selectedId) {
      setDetailState({ id: selectedId, skill: created })
      return
    }
    const controller = new AbortController()
    setDetailState(null)
    void api.cloudSkill(selectedId, controller.signal).then(skill => {
      if (!controller.signal.aborted) setDetailState({ id: selectedId, skill })
    }).catch(caught => {
      if (!controller.signal.aborted) setDetailState({ id: selectedId, error: errorMessage(caught) })
    })
    return () => controller.abort()
  }, [api, identity, selectedId, retry])

  const detail = detailState?.id === selectedId ? detailState?.skill : undefined
  const detailError = detailState?.id === selectedId ? detailState?.error : undefined
  const overview = !selectedId && !creating
  const heading = overview ? '云端 Skill 库' : creating ? '新建 Skill' : detail?.name ?? '云端 Skill'

  const run: RunAction = async action => {
    if (operation.current || syncPending) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setError(null)
    try {
      return await action(controller.signal)
    } catch (caught) {
      if (!controller.signal.aborted) {
        const message = errorMessage(caught)
        setError(caught instanceof ApiError && caught.status === 409 ? message + ' 当前草稿已保留。' : message)
      }
    } finally {
      operation.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  async function copy(slug: string) {
    try {
      await navigator.clipboard.writeText('$' + slug)
      toast.success('已复制 $' + slug)
    } catch {
      setError('无法复制调用指令，请检查浏览器剪贴板权限。')
    }
  }
  function download(skill: CloudSkillSummary) {
    void run(async signal => {
      const blob = await api.exportCloudSkillZip(skill.id, signal)
      signal.throwIfAborted()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = skill.slug + '.zip'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    })
  }
  function closeEditor() {
    setDiscard(false)
    setError(null)
    setNewDraft(null)
    setDirty(false)
    if (selectedId) onSelect(undefined, dirty)
  }
  function importDraft(event: ChangeEvent<HTMLInputElement>, fromFolder: boolean) {
    const files = takeFiles(event)
    if (!files.length || !limits) return
    void run(async signal => {
      const imported = fromFolder
        ? await readSkillFiles(files, true, limits).then(({ root, files }) => makeFolderDraft(root, files, limits))
        : await parseZip(api, files[0], limits, signal)
      signal.throwIfAborted()
      setNewDraft(imported)
    })
  }
  async function save(draft: SkillDraft) {
    if (!limits || detail?.canEdit === false || (!detail && !creating)) return
    return run(async signal => {
      const input = writeInput(draft, limits)
      const saved = detail
        ? await api.updateCloudSkill(detail.id, { ...input, expectedVersion: detail.version }, signal)
        : await api.createCloudSkill(input, signal)
      signal.throwIfAborted()
      if (!detail) justCreated.current = saved
      setDetailState({ id: saved.id, skill: saved })
      setNewDraft(null)
      setDirty(false)
      onSaved(saved)
      toast.success('已保存云端 Skill。')
      return saved
    })
  }
  function remove(skill: CloudSkillSummary) {
    setError(null)
    setDeleting(skill)
  }
  async function confirmDelete(skill: CloudSkillSummary) {
    await run(async signal => {
      await api.deleteCloudSkill(skill.id, skill.version, signal)
      signal.throwIfAborted()
      setDeleting(null)
      setDirty(false)
      onDeleted(skill.id)
      toast.success('已删除云端 Skill。')
    })
  }
  function checkOfficialUpdates() {
    void run(async signal => {
      const result = await api.checkOfficialSkills(signal)
      signal.throwIfAborted()
      onSkillsReplaced?.(result.skills)
      if (result.error) {
        setError('检查官方 Skill 更新失败：' + result.error)
        return
      }
      if (result.updatedIds.length > 0) {
        toast.success(`已自动更新 ${result.updatedIds.length} 个官方 Skill。`)
      } else if (result.skills.some(skill => skill.official?.updateAvailable)) {
        toast.success('检测到官方 Skill 有新版本，已保留你的自定义内容，可在详情中手动更新。')
      } else {
        toast.success(hasUpstream ? '官方 Skill 已是最新版本。' : '已检查内置版本。')
      }
    })
  }
  async function updateOfficial(input: OfficialSkillUpdate) {
    if (!detail?.canEdit || (input.action && dirty)) return
    if (input.action === 'follow' ? !canFollowOfficial(detail) : !detail.official) return
    return run(async signal => {
      const updated = await api.updateOfficialSkill(detail.id, { ...input, expectedVersion: detail.version }, signal)
      signal.throwIfAborted()
      setDetailState({ id: updated.id, skill: updated })
      onSaved(updated)
      if (input.action === 'follow') {
        toast.success('已跟随官方版本。')
      } else if (input.action === 'apply') {
        toast.success(hasExternalSource(updated) ? '已同步到官方最新版本。' : '已恢复内置版本。')
      } else if (input.syncToNode !== undefined) {
        toast.success(input.syncToNode ? '已在 ForkSelf 中启用。' : '已在 ForkSelf 中停用，设备上的原生安装仍保留。')
      } else if (input.autoUpdate !== undefined) {
        const mode = hasExternalSource(updated) ? '自动更新' : '随平台更新'
        toast.success(input.autoUpdate ? `已开启${mode}。` : `已关闭${mode}。`)
      }
      return updated
    })
  }

  const hasOfficialSkills = skills.some(skill => Boolean(skill.official))
  const hasUpstream = skills.some(hasExternalSource)

  return <main className="module-main configuration-workspace-main cloud-skill-main" aria-label={heading} aria-busy={busy}>
    <header className="module-toolbar cloud-skill-toolbar">
      {onOpenNavigation ? <div className="module-context-toggle">
        <SkillIconAction label="打开配置分类" disabled={busy} onClick={onOpenNavigation}><Menu size={18} aria-hidden="true" /></SkillIconAction>
      </div> : null}
      {!overview ? <SkillIconAction label="返回 Skill 库" disabled={busy} onClick={() => dirty ? setDiscard(true) : closeEditor()}><ArrowLeft size={16} aria-hidden="true" /></SkillIconAction> : null}
      <h1>{heading}</h1>
      {overview ? <div className="cloud-skill-actions">
        {hasOfficialSkills ? <UIButton size="sm" variant="ghost" disabled={busy || !limits} onClick={checkOfficialUpdates}><RefreshCw size={14} aria-hidden="true" />{hasUpstream ? '检查官方更新' : '检查内置版本'}</UIButton> : null}
        <UIButton size="sm" variant="outline" disabled={busy || !limits} onClick={() => folder.current?.click()}><FolderOpen size={14} aria-hidden="true" />导入文件夹</UIButton>
        <UIButton size="sm" variant="outline" disabled={busy || !limits} onClick={() => zip.current?.click()}><FileArchive size={14} aria-hidden="true" />导入 .zip 包</UIButton>
        <UIButton size="sm" variant="default" disabled={busy || !limits} onClick={() => { setError(null); setNewDraft('empty') }}><Plus size={14} aria-hidden="true" />新建 Skill</UIButton>
      </div> : <div className="cloud-skill-actions">
        {detail?.scope === 'personal' && !detail.projectId && !detail.storageBinding && detail.ownerId === api.currentUser?.id ? <SkillNativeSync
          key={detail.id}
          api={api}
          active={active}
          machines={machines}
          skill={detail}
          disabled={working || dirty}
          pending={syncPending}
          onPendingChange={setSyncPending}
          receipt={receipts[detail.id]}
          onReceiptChange={receipt => setReceipts(current => {
            const next = { ...current }
            if (receipt) next[detail.id] = receipt
            else delete next[detail.id]
            return next
          })}
        /> : null}
        {detail ? <Tooltip content="导出已保存的 Skill 包"><UIButton size="sm" variant="outline" disabled={busy} onClick={() => download(detail)}><Download size={14} aria-hidden="true" />导出 .zip</UIButton></Tooltip> : null}
        {detail?.canEdit && !detail.official?.protected ? <UIButton size="sm" variant="ghost" disabled={busy} onClick={() => remove(detail)}><Trash2 size={14} aria-hidden="true" />删除</UIButton> : null}
      </div>}
    </header>
    <input type="file" aria-label="导入 Skill 文件夹" hidden ref={folder} {...directoryInput} multiple onChange={event => importDraft(event, true)} />
    <input type="file" aria-label="导入 Skill 压缩包" hidden ref={zip} accept=".zip,application/zip" onChange={event => importDraft(event, false)} />
    <div className="cloud-skill-scroll">
    <div className="cloud-skill-page">
      {listError ? <Notice tone="error">无法加载云端 Skill。 {listError} {onRetryList ? <Button size="sm" onClick={onRetryList}>重新加载</Button> : null}</Notice> : null}
      {error && !deleting ? <Notice tone="error">{error}</Notice> : null}
      {detailError ? <Notice tone="error">{detailError} <Button size="sm" onClick={() => setRetry(value => value + 1)}>重新加载详情</Button></Notice> : null}
      {overview && (limits || !listError) ? <SkillLibrary skills={skills} filter={filter} busy={busy} open={onSelect} copy={copy} download={download} remove={remove} /> : null}
      {(!limits && !listError) || (selectedId && !detail && !detailError) ? <p className="cloud-skill-muted" role="status">正在加载云端 Skill…</p> : null}
      {limits && (detail || creating) ? <SkillEditor
        key={detail?.id ?? 'new'}
        api={api}
        detail={detail}
        imported={newDraft !== 'empty' ? newDraft ?? undefined : undefined}
        projects={projects}
        limits={limits}
        busy={busy}
        dirty={dirty}
        error={error}
        onDirtyChange={setDirty}
        onSave={save}
        onUpdateOfficial={updateOfficial}
        onCopy={copy}
        onError={setError}
        run={run}
      /> : null}
    </div>
    </div>
    <DiscardConfirmDialog open={discard} confirmLabel="放弃并返回" onCancel={() => setDiscard(false)} onConfirm={closeEditor} />
    {deleting ? <ConfirmDialog title="删除云端 Skill？" description={dirty ? '删除会同时丢弃当前未保存的修改。' : '删除后，对话中将无法再调用 $' + deleting.slug + '。'} confirmLabel="删除 Skill" busy={busy} error={error} onCancel={() => { setDeleting(null); setError(null) }} onConfirm={() => confirmDelete(deleting)} /> : null}
  </main>
}

function takeFiles(event: ChangeEvent<HTMLInputElement>): File[] {
  const files = Array.from(event.currentTarget.files ?? [])
  event.currentTarget.value = ''
  return files
}

type EditorProps = {
  api: PlatformApi
  detail?: CloudSkillDetail
  imported?: ParsedCloudSkillZip
  projects: readonly Project[]
  limits: CloudSkillLimits
  busy: boolean
  dirty: boolean
  error: string | null
  onDirtyChange: (dirty: boolean) => void
  onSave: (draft: SkillDraft) => Promise<CloudSkillDetail | undefined>
  onUpdateOfficial?: (input: OfficialSkillUpdate) => Promise<CloudSkillDetail | undefined>
  onCopy: (slug: string) => void
  onError: (error: string | null) => void
  run: RunAction
}

function SkillEditor({ api, detail, imported, projects, limits, busy, dirty, error, onDirtyChange, onSave, onUpdateOfficial, onCopy, onError, run }: EditorProps) {
  const id = useId()
  const [baseline, setBaseline] = useState(() => toDraft(detail))
  const [draft, setDraft] = useState(() => imported ? toDraft(imported) : baseline)
  const [slugEdited, setSlugEdited] = useState(Boolean(detail || imported?.slug))
  const [activePath, setActivePath] = useState(skillEntryPath)
  const [pathDialog, setPathDialog] = useState<'new' | 'rename' | null>(null)
  const [replacement, setReplacement] = useState<File | null>(null)
  const [officialAction, setOfficialAction] = useState<OfficialSkillUpdate['action']>()
  const uploadFiles = useRef<HTMLInputElement>(null)
  const uploadFolder = useRef<HTMLInputElement>(null)
  const uploadZip = useRef<HTMLInputElement>(null)
  const readOnly = detail?.canEdit === false
  const disabled = busy || readOnly
  const external = detail && hasExternalSource(detail)
  const applyLabel = external ? '更新到最新' : '使用内置版本'
  const editableProjects = projects.filter(project => canCreateProjectSession(project.myRole))
  const personalAllowed = !detail || !api.currentUser || detail.ownerId === api.currentUser.id || detail.scope === 'personal'
  const scopeOptions = [
    { value: 'personal', label: '个人私有（仅自己可用）', disabled: !personalAllowed, description: personalAllowed ? undefined : '只有 Skill 所有者可以移入个人库。' },
    ...editableProjects.map(project => ({ value: 'project:' + project.id, label: '项目共享 · ' + project.name })),
  ]
  const scopeValue = draft.projectId ? 'project:' + draft.projectId : 'personal'
  if (draft.projectId && !scopeOptions.some(option => option.value === scopeValue)) {
    const name = projects.find(project => project.id === draft.projectId)?.name ?? detail?.projectName ?? draft.projectId
    scopeOptions.push({ value: scopeValue, label: '项目共享 · ' + name, disabled: true })
  }
  const files = [...draft.files].sort((a, b) => a.path === skillEntryPath ? -1 : b.path === skillEntryPath ? 1 : a.path.localeCompare(b.path))
  const activeFile = draft.files.find(file => file.path === activePath)
  const isEntry = activeFile?.path === skillEntryPath
  const frontmatter = isEntry && activeFile.isText ? parseSkillFrontmatterClient(activeFile.content ?? '') : null
  const canImportFrontmatter = Boolean(frontmatter && (
    (frontmatter.name && frontmatter.name !== draft.slug) || (frontmatter.description && frontmatter.description !== draft.description)
  ))
  useEffect(() => { onDirtyChange(draft !== baseline) }, [draft, baseline, onDirtyChange])

  function edit(fields: Partial<SkillDraft>) {
    onError(null)
    setDraft(current => ({ ...current, ...fields }))
  }
  function editActiveFile(updated: CloudSkillFileEntry) {
    edit({ files: draft.files.map(file => file.path === activeFile?.path ? updated : file) })
  }
  async function save() {
    if (disabled || !dirty) return
    const saved = await onSave(draft)
    if (!saved) return
    const clean = toDraft(saved)
    setBaseline(clean)
    setDraft(clean)
    setSlugEdited(true)
  }
  function changePath(rawPath: string) {
    const path = normalizeSkillFilePath(rawPath)
    const renaming = pathDialog === 'rename' && activeFile
    const next = renaming
      ? draft.files.map(file => file === activeFile ? { ...file, path } : file)
      : [...draft.files, skillTextFile(path, '')]
    validateSkillPackage(next, limits)
    edit({ files: next })
    setActivePath(path)
    setPathDialog(null)
  }
  function upload(event: ChangeEvent<HTMLInputElement>, folder: boolean) {
    const chosen = takeFiles(event)
    if (!chosen.length || disabled) return
    void run(async signal => {
      const importedFiles = await readSkillFiles(chosen, folder, limits, draft.files)
      signal.throwIfAborted()
      edit({ files: [...draft.files, ...importedFiles.files] })
      setActivePath(importedFiles.files[0].path)
    })
  }
  async function replacePackage(zip: File) {
    await run(async signal => {
      const parsed = await parseZip(api, zip, limits, signal)
      signal.throwIfAborted()
      edit({ files: parsed.files })
      setActivePath(skillEntryPath)
      setReplacement(null)
    })
  }
  function importFrontmatter() {
    if (!frontmatter) return
    const slug = normalizeCloudSkillSlug(frontmatter.name)
    if (slug) setSlugEdited(true)
    edit({
      ...(slug ? { slug, ...(!draft.name ? { name: frontmatter.name } : {}) } : {}),
      ...(frontmatter.description ? { description: frontmatter.description } : {}),
    })
  }

  async function applyOfficial(action: 'apply' | 'follow') {
    if (!onUpdateOfficial || disabled || dirty || draft !== baseline) return
    const updated = await onUpdateOfficial({ action })
    if (!updated) return
    const next = toDraft(updated)
    setBaseline(next)
    setDraft(next)
    setActivePath(skillEntryPath)
    setOfficialAction(undefined)
    onDirtyChange(false)
  }

  return <>
    {detail?.official ? <section className="cloud-skill-official-bar" aria-label="官方 Skill 设置">
      <div className="cloud-skill-badges">
        <span className="cloud-skill-badge cloud-skill-badge-accent">官方内置</span>
        {detail.official.protected ? <span className="cloud-skill-muted">对所有项目生效，可随时停用</span> : null}
        {detail.official.locallyModified ? <span className="cloud-skill-badge">已自定义（已暂停自动覆盖）</span> : null}
        {detail.official.updateAvailable ? <span className="cloud-skill-badge cloud-skill-badge-accent">有新版本</span> : null}
      </div>
      <div className="cloud-skill-actions">
        <SwitchControl
          checked={detail.official.syncToNode}
          disabled={disabled || !onUpdateOfficial}
          onChange={event => void onUpdateOfficial?.({ syncToNode: event.target.checked })}
        >在 ForkSelf 中启用</SwitchControl>
        <SwitchControl
          checked={detail.official.autoUpdate}
          disabled={disabled || !onUpdateOfficial || detail.official.locallyModified}
          onChange={event => void onUpdateOfficial?.({ autoUpdate: event.target.checked })}
        >{external ? '自动更新' : '随平台更新'}</SwitchControl>
        {detail.official.updateAvailable || detail.official.locallyModified ? <Button
          size="sm"
          variant={detail.official.updateAvailable ? 'primary' : 'quiet'}
          disabled={disabled || dirty || !onUpdateOfficial}
          onClick={() => detail.official?.locallyModified ? setOfficialAction('apply') : void applyOfficial('apply')}
        ><RefreshCw size={13} aria-hidden="true" />{applyLabel}</Button> : null}
      </div>
    </section> : null}
    <section className="cloud-skill-group" aria-label="基本设置">
      <div className="cloud-skill-section-head">
        <h2>基本设置</h2>
        {detail && canFollowOfficial(detail) ? <Button
          size="sm"
          variant="quiet"
          disabled={disabled || dirty || !onUpdateOfficial}
          onClick={() => setOfficialAction('follow')}
        ><RefreshCw size={13} aria-hidden="true" />跟随官方版本</Button> : null}
      </div>
      <div className="cloud-skill-panel">
        <div className="cloud-skill-fields">
          <FormField label="归属范围">
            <SelectControl label="归属范围" value={scopeValue} options={scopeOptions} onChange={value => edit({ projectId: value === 'personal' ? '' : value.slice('project:'.length) })} disabled={disabled || Boolean(detail?.official?.protected)} />
          </FormField>
          <FormField label="Skill 名称" required htmlFor={id + '-name'}>
            <Input id={id + '-name'} required maxLength={128} value={draft.name} disabled={disabled} placeholder="例如：线上发布巡检" onChange={event => {
              const name = event.target.value
              edit({ name, ...(!slugEdited && !detail ? { slug: normalizeCloudSkillSlug(name) } : {}) })
            }} />
          </FormField>
          <FormField label="调用指令" required htmlFor={id + '-slug'}>
            <div className="cloud-skill-slug-field">
              <span aria-hidden="true">$</span>
              <Input id={id + '-slug'} required maxLength={64} className="font-mono" value={draft.slug} disabled={disabled} placeholder="release-audit" onChange={event => {
                setSlugEdited(true)
                edit({ slug: event.target.value.replace(/^\$+/, '') })
              }} />
              <SkillIconAction label="复制调用指令" disabled={!validCloudSkillSlug(draft.slug)} onClick={() => onCopy(draft.slug)}><Copy size={15} aria-hidden="true" /></SkillIconAction>
            </div>
          </FormField>
          <FormField className="cloud-skill-description-field" label="用途简介" required htmlFor={id + '-description'}>
            <Input id={id + '-description'} required maxLength={1024} value={draft.description} disabled={disabled} placeholder="说明什么时候调用此 Skill，以及它能完成什么" onChange={event => edit({ description: event.target.value })} />
          </FormField>
        </div>
      </div>
    </section>
    <section className="cloud-skill-group" aria-label="包内文件与内容">
      <div className="cloud-skill-section-head">
        <h2>包内文件与内容</h2>
        <span className="cloud-skill-muted">{files.length} / {limits.maxFiles}</span>
      </div>
    <div className="cloud-skill-package">
      <aside className="cloud-skill-files" aria-label="包内文件">
        {!readOnly ? <div className="cloud-skill-file-tools">
          <Button size="sm" disabled={busy} onClick={() => setPathDialog('new')}><Plus size={14} aria-hidden="true" />新建文件</Button>
          <Button size="sm" variant="quiet" disabled={busy} onClick={() => uploadFiles.current?.click()}><Upload size={14} aria-hidden="true" />上传文件</Button>
          <Button size="sm" variant="quiet" disabled={busy} onClick={() => uploadFolder.current?.click()}><FolderOpen size={14} aria-hidden="true" />上传文件夹</Button>
          <Button size="sm" variant="quiet" disabled={busy} onClick={() => uploadZip.current?.click()}><FileArchive size={14} aria-hidden="true" />导入 .zip 覆盖</Button>
        </div> : null}
        <input type="file" aria-label="上传 Skill 文件" ref={uploadFiles} hidden multiple onChange={event => upload(event, false)} />
        <input type="file" aria-label="上传 Skill 文件夹" ref={uploadFolder} hidden {...directoryInput} multiple onChange={event => upload(event, true)} />
        <input type="file" aria-label="覆盖 Skill 压缩包" ref={uploadZip} hidden accept=".zip,application/zip" onChange={event => {
          const chosen = takeFiles(event)[0]
          if (chosen && !disabled) { onError(null); setReplacement(chosen) }
        }} />
        <ul>
          {files.map(file => <li key={file.path}>
            <Tooltip content={file.path} side="right">
              <button type="button" aria-current={activePath === file.path ? 'true' : undefined} aria-label={file.path} onClick={() => setActivePath(file.path)}>
                {file.isText ? <FileText size={14} aria-hidden="true" /> : <FileArchive size={14} aria-hidden="true" />}
                <span className="cloud-skill-file-line">
                  <code>{file.path}</code>
                  <span className="cloud-skill-file-meta">
                    {formatAttachmentSize(file.size)}
                    {file.path === skillEntryPath ? <span className="cloud-skill-badge cloud-skill-badge-accent">入口</span> : null}
                    {file.executable ? <span className="cloud-skill-badge">可执行</span> : null}
                  </span>
                </span>
              </button>
            </Tooltip>
          </li>)}
        </ul>
      </aside>
      <section className="cloud-skill-preview" aria-label="Skill 文件编辑器">
        {activeFile ? <>
          <div className="cloud-skill-preview-bar">
            <code>{activeFile.path}</code>
            {!readOnly ? <div className="cloud-skill-actions">
              {canImportFrontmatter ? <Tooltip content="从 SKILL.md 的 name 与 description 更新调用指令和用途简介">
                <Button size="sm" variant="quiet" disabled={busy} onClick={importFrontmatter}>读取 Frontmatter</Button>
              </Tooltip> : null}
              {activeFile.isText ? <Tooltip content="将 {{platform.origin}} 插入文件末尾">
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => {
                  const content = activeFile.content ?? ''
                  const separator = content && !/\s$/.test(content) ? ' ' : ''
                  editActiveFile(skillTextFile(activeFile.path, content + separator + '{{platform.origin}}', Boolean(activeFile.executable)))
                }}><Braces size={14} aria-hidden="true" />插入平台变量</Button>
              </Tooltip> : null}
              {!isEntry ? <>
                <SwitchControl checked={Boolean(activeFile.executable)} disabled={busy} onChange={event => editActiveFile({ ...activeFile, executable: event.target.checked })}>可执行 (chmod +x)</SwitchControl>
                <SkillIconAction label="修改相对路径" disabled={busy} onClick={() => setPathDialog('rename')}><Pencil size={14} aria-hidden="true" /></SkillIconAction>
                <SkillIconAction label="删除文件" disabled={busy} onClick={() => {
                  edit({ files: draft.files.filter(file => file !== activeFile) })
                  setActivePath(skillEntryPath)
                }}><Trash2 size={14} aria-hidden="true" /></SkillIconAction>
              </> : null}
            </div> : null}
          </div>
          {activeFile.isText && typeof activeFile.content === 'string' ? <ConfigurationContentEditor
            aria-label="Skill 文件内容"
            kind={isEntry ? 'skill' : activeFile.path.toLowerCase().endsWith('.json') ? 'json' : 'text'}
            filename={activeFile.path}
            resourceKey={activeFile.path}
            value={activeFile.content}
            disabled={busy}
            readOnly={readOnly}
            onSave={save}
            onChange={content => editActiveFile(skillTextFile(activeFile.path, content, Boolean(activeFile.executable)))}
          /> : activeFile.isText ? <Notice tone="error">服务未返回此文本文件的内容。</Notice> : <div className="cloud-skill-binary">
            <FileArchive size={24} aria-hidden="true" />
            <strong>二进制附件 · {formatAttachmentSize(activeFile.size)}</strong>
            <p>二进制附件将原样打包下发至节点目录。</p>
          </div>}
        </> : <Notice tone="error">当前 Skill 缺少入口文件 SKILL.md。请导入有效的 .zip 包。</Notice>}
      </section>
    </div>
    </section>
    <footer className="cloud-skill-save-bar">
      <span role="status">{readOnly ? '只读' : dirty ? '有未保存的修改' : detail ? '已保存' : '新建草稿'}</span>
      {!readOnly ? <UIButton size="sm" variant="default" disabled={busy || !dirty} onClick={() => void save()}>{busy ? '处理中…' : '保存 Skill'}</UIButton> : null}
    </footer>
    {pathDialog ? <SkillPathDialog path={pathDialog === 'rename' ? activePath : undefined} close={() => setPathDialog(null)} onSubmit={changePath} /> : null}
    {replacement ? <ConfirmDialog title="覆盖 Skill 包文件？" description="压缩包将替换草稿中的所有包内文件。保存 Skill 后变更才会生效。" variant="primary" confirmLabel="覆盖文件" busy={busy} error={error} onCancel={() => { onError(null); setReplacement(null) }} onConfirm={() => replacePackage(replacement)} /> : null}
    {officialAction ? <ConfirmDialog
      title={officialAction === 'follow' ? '跟随官方版本？' : '使用官方版本？'}
      description={officialAction === 'follow'
        ? '保留当前 Skill 的 ID 和文件，今后自动接收官方更新。转为受保护的官方 Skill 后，可随时停用，不能删除。'
        : '这会替换你当前的自定义修改。'}
      variant="primary"
      confirmLabel={officialAction === 'follow' ? '确认跟随' : applyLabel}
      busy={busy}
      disabled={dirty || readOnly}
      error={error}
      onCancel={() => { onError(null); setOfficialAction(undefined) }}
      onConfirm={() => applyOfficial(officialAction)}
    /> : null}
  </>
}

function SkillPathDialog({ path, close, onSubmit }: { path?: string; close: () => void; onSubmit: (path: string) => void }) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(path ?? '')
  const [error, setError] = useState<string | null>(null)
  return <Modal title={path ? '修改相对路径' : '新建文件'} close={close}>
    <form className="dialog-body cloud-skill-path-dialog" onSubmit={event => {
      event.preventDefault()
      try { onSubmit(value) } catch (caught) { setError(errorMessage(caught)) }
    }}>
      <FormField label="相对路径" htmlFor={id} required>
        <input id={id} ref={input} autoFocus required value={value} placeholder="例如：scripts/run.py" onChange={event => { setValue(event.target.value); setError(null) }} />
      </FormField>
      {!path ? <div className="cloud-skill-actions">
        {['scripts/', 'references/', 'assets/'].map(prefix => <Button key={prefix} size="sm" variant="quiet" onClick={() => {
          setValue(prefix + value.split('/').at(-1))
          setError(null)
          input.current?.focus()
        }}><code>{prefix}</code></Button>)}
      </div> : null}
      {error ? <Notice tone="error">{error}</Notice> : null}
      <div className="dialog-actions">
        <Button variant="quiet" onClick={close}>取消</Button>
        <Button type="submit" variant="primary">{path ? '确认修改' : '创建文件'}</Button>
      </div>
    </form>
  </Modal>
}
