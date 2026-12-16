import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Folder, GitBranch, LoaderCircle, UserRound } from 'lucide-react'
import type {
  CreateBranchWorkspaceInput,
  CreateMainWorkspaceInput,
  Machine,
  Project,
  Workspace,
  WorkspaceProbeEntry,
  WorkspaceProbeResponse,
} from './types'
import { isDirectoryWithinRoots, summarizeDirectoryLabel } from './composer-helpers'
import { suggestWorkspaceBranchName, workspaceKindLabel } from './workspace-contract'
import { CheckboxControl, FormField } from './form-controls'
import { MachineIcon } from './machine-icon'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import { Button, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'
import './workspace-ui.css'

export type DeriveBranchWorkspaceModalProps = {
  sourceWorkspaces: readonly Workspace[]
  defaultParentWorkspaceId?: string
  projectId?: string
  projectName?: string
  machine?: Machine
  onSubmit: (input: CreateBranchWorkspaceInput) => Promise<Workspace>
  onCreated: (workspace: Workspace) => void
  close: () => void
}

export function DeriveBranchWorkspaceModal(props: DeriveBranchWorkspaceModalProps) {
  return (
    <EnsureToastProvider>
      <DeriveBranchWorkspaceModalInner {...props} />
    </EnsureToastProvider>
  )
}

function DeriveBranchWorkspaceModalInner({
  sourceWorkspaces,
  defaultParentWorkspaceId,
  projectId,
  projectName,
  machine,
  onSubmit,
  onCreated,
  close,
}: DeriveBranchWorkspaceModalProps) {
  const toast = useToast()
  const formId = useId()
  const initialParentId = useMemo(() => {
    if (defaultParentWorkspaceId && sourceWorkspaces.some((ws) => ws.id === defaultParentWorkspaceId)) {
      return defaultParentWorkspaceId
    }
    return sourceWorkspaces.find((ws) => ws.kind === 'main')?.id ?? sourceWorkspaces[0]?.id ?? ''
  }, [defaultParentWorkspaceId, sourceWorkspaces])

  const [parentWorkspaceId, setParentWorkspaceId] = useState(initialParentId)
  const [name, setName] = useState('')
  const [branchName, setBranchName] = useState('')
  const [includeUncommitted, setIncludeUncommitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!parentWorkspaceId && initialParentId) {
      setParentWorkspaceId(initialParentId)
    }
  }, [parentWorkspaceId, initialParentId])

  const selectedParent = useMemo(
    () => sourceWorkspaces.find((ws) => ws.id === parentWorkspaceId),
    [sourceWorkspaces, parentWorkspaceId],
  )

  const parentOptions: ChoiceOption<string>[] = useMemo(
    () =>
      sourceWorkspaces.map((ws) => ({
        value: ws.id,
        label: ws.name,
        description: [workspaceKindLabel(ws.kind), ws.branchName, ws.path].filter(Boolean).join(' · '),
        icon: ws.kind === 'branch' ? <GitBranch size={13} /> : <Folder size={13} />,
      })),
    [sourceWorkspaces],
  )

  const suggestedBranch = suggestWorkspaceBranchName(name)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!parentWorkspaceId) {
      setError('请选择源工作区。')
      return
    }
    if (!trimmedName) {
      setError('请输入新工作区名称。')
      return
    }
    const trimmedBranch = branchName.trim()
    if (trimmedBranch && /\s/.test(trimmedBranch)) {
      setError('分支名不能包含空白字符。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const targetProjectId = selectedParent?.projectId ?? projectId ?? ''
      const targetMachineId = selectedParent?.machineId ?? machine?.id
      const created = await onSubmit({
        ...(targetProjectId ? { projectId: targetProjectId } : {}),
        ...(targetMachineId ? { machineId: targetMachineId } : {}),
        kind: 'branch',
        parentWorkspaceId,
        name: trimmedName,
        ...(trimmedBranch ? { branchName: trimmedBranch } : {}),
        includeUncommitted,
      })
      if (!mountedRef.current) return
      toast.success(`已派生分支工作区「${created.name}」。`)
      onCreated(created)
      close()
    } catch (caught) {
      if (mountedRef.current) setError(errorMessage(caught))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <Modal
      title="派生分支工作区"
      close={() => { if (!busy) close() }}
      preventClose={busy}
    >
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="workspace-modal-context">
          <div className="workspace-modal-kv">
            <span className="workspace-modal-kv-label">所属范围</span>
            <span className="workspace-modal-kv-value">
              {projectName ? (
                <span>{projectName}</span>
              ) : (
                <>
                  <UserRound size={13} aria-hidden="true" />
                  <span>个人空间</span>
                </>
              )}
            </span>
          </div>
          {machine ? (
            <div className="workspace-modal-kv">
              <span className="workspace-modal-kv-label">目标机器</span>
              <span className="workspace-modal-kv-value">
                <MachineIcon os={machine.os} kind={machine.kind} size={13} />
                <span>{machine.name}</span>
              </span>
            </div>
          ) : null}
        </div>

        <FormField label="源工作区" required>
          <SelectControl
            label="源工作区"
            value={parentWorkspaceId}
            options={parentOptions}
            disabled={busy || parentOptions.length === 0}
            placeholder="暂无可用源工作区"
            onChange={(next) => {
              setParentWorkspaceId(next)
              setError(null)
            }}
          />
        </FormField>

        <FormField label="工作区名称" required htmlFor={`${formId}-name`}>
          <input
            id={`${formId}-name`}
            autoFocus
            maxLength={120}
            placeholder="例如：feat-workspace-model"
            value={name}
            disabled={busy}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
          />
        </FormField>

        <FormField
          label="自定义分支名（可选）"
          htmlFor={`${formId}-branch`}
          hint={suggestedBranch ? `留空将自动规范化生成：${suggestedBranch}` : '留空将按工作区名称自动生成 ws/<名称> 分支。'}
        >
          <input
            id={`${formId}-branch`}
            className="mono"
            maxLength={120}
            placeholder={suggestedBranch || 'ws/feat-workspace-model'}
            value={branchName}
            disabled={busy}
            onChange={(event) => {
              setBranchName(event.target.value)
              setError(null)
            }}
          />
        </FormField>

        <CheckboxControl
          checked={includeUncommitted}
          disabled={busy}
          onChange={(event) => setIncludeUncommitted(event.target.checked)}
        >
          带入未提交改动（将源工作区当前未提交修改一并应用到新分支工作区）
        </CheckboxControl>

        <Notice tone="info">
          若源目录包含 Git 仓库（含多子仓）将自动创建原生 worktree；若为无 Git 目录将安全复制并记录基线快照。
        </Notice>

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !parentWorkspaceId || !name.trim()}
          >
            {busy ? <LoaderCircle size={14} className="account-spin" aria-hidden="true" /> : <GitBranch size={14} aria-hidden="true" />}
            {busy ? '正在派生…' : '创建分支工作区'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export type CreateMainWorkspaceModalProps = {
  machine: Machine
  project?: Project
  onProbeMachine?: (machineId: string, cwd?: string, signal?: AbortSignal) => Promise<WorkspaceProbeResponse>
  onSubmit: (input: CreateMainWorkspaceInput) => Promise<Workspace>
  onCreated: (workspace: Workspace) => void
  close: () => void
}

export function CreateMainWorkspaceModal(props: CreateMainWorkspaceModalProps) {
  return (
    <EnsureToastProvider>
      <CreateMainWorkspaceModalInner {...props} />
    </EnsureToastProvider>
  )
}

function CreateMainWorkspaceModalInner({
  machine,
  project,
  onProbeMachine,
  onSubmit,
  onCreated,
  close,
}: CreateMainWorkspaceModalProps) {
  const toast = useToast()
  const formId = useId()
  const isCluster = machine.kind === 'kubernetes_cluster'
  const defaultRoot = machine.roots[0] ?? ''
  const [path, setPath] = useState(isCluster ? '' : defaultRoot)
  const [name, setName] = useState(() => (
    isCluster
      ? (project ? `${project.name} 主工作区` : '个人默认工作区')
      : summarizeDirectoryLabel(defaultRoot) || (project ? project.name : '')
  ))
  const nameTouchedRef = useRef(false)
  const [bootstrapFromManifest, setBootstrapFromManifest] = useState(() => Boolean(isCluster && project?.repoManifest))
  const [probedEntries, setProbedEntries] = useState<WorkspaceProbeEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (isCluster || !onProbeMachine || !machine.online || machine.revoked || !machine.workspaceProbe) return
    const controller = new AbortController()
    void onProbeMachine(machine.id, defaultRoot || undefined, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && mountedRef.current) {
          setProbedEntries(res.entries.slice(0, 8))
        }
      })
      .catch(() => {
        // Directory probing is a best-effort convenience; users can always enter an allowed path directly.
      })
    return () => controller.abort()
  }, [isCluster, onProbeMachine, machine.id, machine.online, machine.revoked, machine.workspaceProbe, defaultRoot])

  const pathPresets = useMemo(() => {
    const seen = new Set<string>()
    const list: Array<{ path: string; label: string }> = []
    for (const root of machine.roots) {
      const trimmed = root.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      list.push({ path: trimmed, label: summarizeDirectoryLabel(trimmed) || trimmed })
    }
    for (const entry of probedEntries) {
      const trimmed = entry.path.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      list.push({ path: trimmed, label: entry.name || summarizeDirectoryLabel(trimmed) || trimmed })
    }
    return list
  }, [machine.roots, probedEntries])

  const usesSharedVolume = machine.clusterConfig?.workspaceStorage === 'pvc'
  const canBootstrapFromManifest = isCluster && Boolean(project?.repoManifest)

  const pathValid = isCluster || (Boolean(path.trim()) && isDirectoryWithinRoots(path.trim(), machine.roots, machine.os))

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('请输入工作区名称。')
      return
    }
    if (!isCluster) {
      const trimmedPath = path.trim()
      if (!trimmedPath) {
        setError('请选择或输入本地工作目录路径。')
        return
      }
      if (!isDirectoryWithinRoots(trimmedPath, machine.roots, machine.os)) {
        setError('所选路径不在该机器允许的根目录范围内，请检查后重试。')
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      const created = await onSubmit({
        ...(project ? { projectId: project.id } : {}),
        machineId: machine.id,
        kind: 'main',
        name: trimmedName,
        ...(!isCluster ? { path: path.trim() } : {}),
        ...(canBootstrapFromManifest ? { bootstrapFromManifest } : {}),
      })
      if (!mountedRef.current) return
      toast.success(isCluster ? `已初始化主工作区「${created.name}」。` : `已绑定主工作区「${created.name}」。`)
      onCreated(created)
      close()
    } catch (caught) {
      if (mountedRef.current) setError(errorMessage(caught))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <Modal
      title={isCluster ? '初始化主工作区' : '绑定主工作区目录'}
      close={() => { if (!busy) close() }}
      preventClose={busy}
    >
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="workspace-modal-context">
          <div className="workspace-modal-kv">
            <span className="workspace-modal-kv-label">所属范围</span>
            <span className="workspace-modal-kv-value">
              {project ? (
                <span>{project.name}</span>
              ) : (
                <>
                  <UserRound size={13} aria-hidden="true" />
                  <span>个人空间</span>
                </>
              )}
            </span>
          </div>
          <div className="workspace-modal-kv">
            <span className="workspace-modal-kv-label">目标机器</span>
            <span className="workspace-modal-kv-value">
              <MachineIcon os={machine.os} kind={machine.kind} size={13} />
              <span>{machine.name}</span>
            </span>
          </div>
        </div>

        <FormField label="工作区名称" required htmlFor={`${formId}-name`}>
          <input
            id={`${formId}-name`}
            autoFocus
            maxLength={120}
            placeholder={project ? `${project.name} 主工作区` : '主工作区名称'}
            value={name}
            disabled={busy}
            onChange={(event) => {
              nameTouchedRef.current = true
              setName(event.target.value)
              setError(null)
            }}
          />
        </FormField>

        {isCluster ? (
          <>
            <p className="workspace-modal-hint">
              {usesSharedVolume ? '系统会在共享持久卷上分配目录，创建后可查看实际路径。' : '系统会在 Worker 上分配目录，创建后可查看实际路径。'}
            </p>
            {canBootstrapFromManifest ? (
              <CheckboxControl
                checked={bootstrapFromManifest}
                disabled={busy}
                onChange={(event) => setBootstrapFromManifest(event.target.checked)}
              >
                按项目仓库清单初始化（若目录为空则按项目 RepoManifest 自动拉取）
              </CheckboxControl>
            ) : null}
          </>
        ) : (
          <FormField
            label="本地工作目录路径"
            required
            htmlFor={`${formId}-path`}
            hint={machine.roots.length > 0 ? `允许范围：${machine.roots.join('、')}` : '当前机器未配置允许目录。'}
            error={path.trim() && !pathValid ? '路径必须位于该机器允许的根目录范围内。' : undefined}
          >
            <input
              id={`${formId}-path`}
              className="mono"
              placeholder={defaultRoot || '/workspace/project'}
              value={path}
              disabled={busy}
              onChange={(event) => {
                const nextPath = event.target.value
                setPath(nextPath)
                if (!nameTouchedRef.current) {
                  setName(summarizeDirectoryLabel(nextPath))
                }
                setError(null)
              }}
            />
            {pathPresets.length > 0 ? (
              <div className="workspace-path-presets" aria-label="快捷目录选择">
                {pathPresets.map((preset) => (
                  <button
                    key={preset.path}
                    type="button"
                    className={`workspace-path-chip${path.trim() === preset.path ? ' is-active' : ''}`}
                    disabled={busy}
                    onClick={() => {
                      setPath(preset.path)
                      if (!nameTouchedRef.current) {
                        setName(preset.label)
                      }
                      setError(null)
                    }}
                  >
                    <Folder size={11} aria-hidden="true" />
                    <span>{preset.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </FormField>
        )}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !name.trim() || !pathValid}
          >
            {busy ? <LoaderCircle size={14} className="account-spin" aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />}
            {busy ? '正在处理…' : isCluster ? '初始化主工作区' : '绑定主工作区'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
