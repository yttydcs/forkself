import { useEffect, useRef, useState } from 'react'
import { Monitor, RefreshCw, Undo2 } from 'lucide-react'
import type { PlatformApi } from './api'
import type { SyncConfiguration, SyncOperation, SyncResult, SyncTarget } from './resource-sync-contract'
import { inlineSyncLimit } from './resource-sync-contract'
import type { Machine } from './types'
import { FormField } from './form-controls'
import { HarnessIcon } from './harness-icon'
import { harnessLabel } from './harness-label'
import { SelectControl } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import { Button, ConfirmDialog, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'

export type SavedSyncReceipt = { operationId: string; resourceVersion: number }

function incompatibleTarget(target: SyncTarget, kind: SyncConfiguration['kind'], size: number) {
  if (!target.scopes.includes('user')) return '暂不支持此范围'
  if (!target.kinds.includes(kind) || (kind === 'skill_bundle' && !target.id.endsWith('-user-skills'))) return '不支持此配置类型'
  if (size > target.maxBytes || (kind !== 'skill_bundle' && size > inlineSyncLimit)) return '文件超过同步大小限制'
}

type Props = {
  api: PlatformApi
  configuration: SyncConfiguration
  machines: Machine[]
  open: boolean
  close: () => void
  onPendingChange: (pending: boolean) => void
  receipt?: SavedSyncReceipt
  onReceiptChange?: (receipt: SavedSyncReceipt | null) => void
  onSynced?: () => void
  initialSelection?: { machineId: string; harnessId: string; targetId?: string } | null
}

export function ResourceSync(props: Props) {
  return (
    <EnsureToastProvider>
      <ResourceSyncContent {...props} />
    </EnsureToastProvider>
  )
}

function ResourceSyncContent({
  api,
  configuration,
  machines,
  open,
  close,
  onPendingChange,
  receipt,
  onReceiptChange,
  onSynced,
  initialSelection,
}: Props) {
  const toast = useToast()
  const [machineId, setMachineId] = useState('')
  const [harnessId, setHarnessId] = useState('')
  const [targetId, setTargetId] = useState('')
  const [targets, setTargets] = useState<SyncTarget[]>([])
  const [preview, setPreview] = useState<SyncOperation | null>(null)
  const [operation, setOperation] = useState<SyncOperation | null>(null)
  const [appliedReceipt, setAppliedReceipt] = useState<SyncOperation | null>(null)
  const [receiptVerified, setReceiptVerified] = useState(false)
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false)
  const successOperation = useRef('')
  const pendingTargetIdRef = useRef<string | undefined>(undefined)
  const wasOpenRef = useRef(false)
  const [pollRevision, setPollRevision] = useState(0)
  const context = `${api.identityKey}:${configuration.id}:${configuration.version}:${machineId}:${harnessId}:${targetId}`
  const contextRef = useRef(context)
  contextRef.current = context
  const pendingRef = useRef<AbortController | null>(null)
  const targetsRequestRef = useRef('')
  const machine = machines.find(value => value.id === machineId && value.ownerId === api.currentUser?.id)
  const harness = machine?.harnesses.find(value => value.id === harnessId)
  const target = targets.find(value => value.id === targetId)
  const pending = submitting || operation?.status === 'pending'
  const supportedMachine = Boolean(machine?.online && !machine.revoked && machine.resourceSync === true)
  const bundle = configuration.kind === 'skill_bundle'
  const validTarget = target && !incompatibleTarget(target, configuration.kind, configuration.size)
  const result = operation?.result
  const finishedApply = operation?.status === 'succeeded' && operation.action === 'apply'

  useEffect(() => { onPendingChange(pending); return () => onPendingChange(false) }, [pending, onPendingChange])
  useEffect(() => () => pendingRef.current?.abort(), [])
  useEffect(() => {
    if (!open) {
      setRestoreConfirmOpen(false)
      if (operation?.status !== 'pending' && !targets.length) {
        targetsRequestRef.current = ''
      }
      wasOpenRef.current = false
      return
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true
      if (initialSelection) {
        setMachineId(initialSelection.machineId)
        setHarnessId(initialSelection.harnessId)
        pendingTargetIdRef.current = initialSelection.targetId
      }
      if (!targets.length && operation?.status !== 'pending') {
        targetsRequestRef.current = ''
        if (operation?.status === 'failed' || operation?.status === 'expired') {
          setOperation(null)
        }
        setError(null)
      }
    }
  }, [open, initialSelection, operation?.status, targets.length])

  useEffect(() => {
    targetsRequestRef.current = ''
    pendingRef.current?.abort()
    setSubmitting(false)
    setTargets([])
    setTargetId('')
    setPreview(null)
    setOperation(null)
    setError(null)
  }, [api, configuration.id, configuration.version, machineId, harnessId])

  useEffect(() => {
    if (!targets.length || targetId || !pendingTargetIdRef.current) return
    const preferred = pendingTargetIdRef.current
    pendingTargetIdRef.current = undefined
    const matched = targets.find(item => item.id === preferred && !incompatibleTarget(item, configuration.kind, configuration.size))
    if (matched) setTargetId(matched.id)
  }, [targets, targetId, configuration.kind, configuration.size])

  useEffect(() => {
    if (!open || !receipt?.operationId) return
    const controller = new AbortController()
    setReceiptVerified(false); setReceiptError(null)
    void api.resourceSyncOperation(receipt.operationId, controller.signal).then(value => {
      if (controller.signal.aborted) return
      if (value.id !== receipt.operationId || value.action !== 'apply' || value.status !== 'succeeded' || value.resourceId && value.resourceId !== configuration.id) throw new Error('此同步收据不可用于恢复备份。')
      setAppliedReceipt({ ...value, resourceVersion: value.resourceVersion ?? receipt.resourceVersion }); setReceiptVerified(true)
    }).catch(caught => { if (!controller.signal.aborted) setReceiptError(`备份记录暂不可用：${errorMessage(caught)}`) })
    return () => controller.abort()
  }, [api, open, receipt?.operationId, receipt?.resourceVersion, configuration.id])

  function remember(next: SyncOperation) {
    if ((next.action === 'apply' || next.action === 'rollback') && next.id !== successOperation.current) {
      successOperation.current = next.id
      toast.success(next.action === 'apply' ? '已同步到设备。' : '已恢复同步前的版本。')
      onSynced?.()
    }
    if (next.action === 'apply') {
      const saved = { ...next, resourceId: next.resourceId ?? configuration.id, resourceVersion: next.resourceVersion ?? configuration.version }
      setAppliedReceipt(saved)
      setReceiptVerified(true)
      onReceiptChange?.({ operationId: saved.id, resourceVersion: saved.resourceVersion })
    }
    if (next.action === 'rollback') {
      setAppliedReceipt(null)
      setReceiptVerified(false)
      onReceiptChange?.(null)
    }
  }
  function accept(next: SyncOperation, expected = { machineId, harnessId }) {
    if (next.machineId !== expected.machineId || next.harnessId !== expected.harnessId) throw new Error('同步结果与所选设备不一致，请重新读取位置。')
    setOperation(next)
    if (next.status === 'failed' || next.status === 'expired') setError(next.error ?? '同步操作未完成，请重新预览后重试。')
    if (next.status === 'succeeded' && next.result) {
      if (next.action === 'targets') setTargets(next.result.targets ?? [])
      if (next.action === 'preview') setPreview(next)
      remember(next)
    }
  }
  async function submit(work: (signal: AbortSignal) => Promise<SyncOperation>, expectedOperation?: { machineId: string; harnessId: string }) {
    if (pending) return
    pendingRef.current?.abort()
    const controller = new AbortController(); pendingRef.current = controller
    const expected = contextRef.current
    setSubmitting(true); setError(null)
    try { const next = await work(controller.signal); if (!controller.signal.aborted && contextRef.current === expected) accept(next, expectedOperation) }
    catch (caught) { if (!controller.signal.aborted && contextRef.current === expected) setError(errorMessage(caught)) }
    finally { if (!controller.signal.aborted && contextRef.current === expected) setSubmitting(false) }
  }
  useEffect(() => {
    if (!open || !supportedMachine || !harness?.available || targetId || targets.length || operation || error) return
    const key = `${api.identityKey}:${configuration.id}:${configuration.version}:${machineId}:${harnessId}`
    if (targetsRequestRef.current === key) return
    targetsRequestRef.current = key
    void submit(signal => api.resourceSyncTargets({ machineId, harnessId }, signal))
  }, [api, open, supportedMachine, harness?.available, machineId, harnessId, targetId, targets.length, operation, error, configuration.id, configuration.version])
  useEffect(() => {
    if (!open || operation?.status !== 'pending') return
    const controller = new AbortController()
    const expected = context
    let timer: number | undefined
    const poll = async () => {
      try {
        const next = await api.resourceSyncOperation(operation.id, controller.signal)
        if (controller.signal.aborted || contextRef.current !== expected) return
        if (next.id !== operation.id || next.action !== operation.action || next.machineId !== operation.machineId || next.harnessId !== operation.harnessId) throw new Error('同步回执不匹配，请关闭后重新查看。')
        if (next.status === 'pending') timer = window.setTimeout(poll, 1000)
        else {
          setOperation(next)
          if (next.status === 'failed' || next.status === 'expired') setError(next.error ?? '操作已失效，请重新预览。')
          if (next.status === 'succeeded' && next.result) { if (next.action === 'targets') setTargets(next.result.targets ?? []); if (next.action === 'preview') setPreview(next); remember(next) }
        }
      } catch (caught) { if (!controller.signal.aborted && contextRef.current === expected) setError(errorMessage(caught)) }
    }
    void poll()
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }, [api, context, open, pollRevision, operation?.id, operation?.action, operation?.machineId, operation?.harnessId, operation?.status])
  if (!open) return null
  const receiptMachine = machines.find(value => value.id === appliedReceipt?.machineId && value.ownerId === api.currentUser?.id)
  const receiptHarness = appliedReceipt ? receiptMachine?.harnesses.find(value => value.id === appliedReceipt.harnessId) : undefined
  const receiptHarnessLabel = appliedReceipt
    ? receiptHarness
      ? harnessLabel(receiptHarness, receiptMachine?.harnesses ?? [])
      : appliedReceipt.harnessId
    : ''
  const canRestore = Boolean(receiptVerified && receiptMachine?.online && !receiptMachine.revoked && receiptMachine.resourceSync === true)
  const targetOptions = targets.map(value => {
    const description = incompatibleTarget(value, configuration.kind, configuration.size)
    return { value: value.id, label: value.label, disabled: Boolean(description), description }
  })
  const showingPreview = Boolean(preview?.result && !finishedApply && operation?.action !== 'rollback')
  function summary(previewResult: SyncResult) {
    return (
      <div className="sync-preview">
        <strong>{previewResult.pathLabel ?? '设备返回的同步位置'}</strong>
        {previewResult.summary ? <p>{previewResult.summary}</p> : null}
        {previewResult.diff ? <pre>{previewResult.diff}</pre> : null}
        {previewResult.warnings?.map((warning, index) => <Notice key={index}>{warning}</Notice>)}
      </div>
    )
  }
  return <>
    <Modal title={`同步「${configuration.name}」`} wide close={close}>
      <div className="dialog-body resource-sync-body">
        <p className="rail-hint">{bundle
          ? '先预览完整 Skill 包的变更。确认后会备份本地版本，再写入所选客户端的用户目录。'
          : '先预览差异再同步。同步时会替换配置中的 {{...}} 变量并在写入前备份。写入后需对应 Harness 重新加载。'}</p>
        <div className="profile-fields">
          <FormField label="同步设备" required>
            <SelectControl label="同步设备" value={machineId} placeholder="选择你的设备" disabled={pending} options={machines.filter(value => value.ownerId === api.currentUser?.id).map(value => ({ value: value.id, label: value.name, icon: <Monitor size={15} />, disabled: !value.online || value.revoked || value.resourceSync !== true, description: value.revoked ? '已撤销' : !value.online ? '离线' : value.resourceSync !== true ? '设备端版本不支持配置同步' : undefined }))} onChange={value => { setMachineId(value); setHarnessId('') }} />
          </FormField>
          <FormField label="同步 Harness" required>
            <SelectControl label="同步 Harness" value={harnessId} placeholder="选择 Harness" disabled={pending || !supportedMachine} options={(machine?.harnesses ?? []).filter(value => value.available || value.id === harnessId).map(value => ({ value: value.id, label: harnessLabel(value, machine?.harnesses ?? []), icon: <HarnessIcon harness={value} size={16} />, disabled: !value.available, description: value.reason }))} onChange={value => setHarnessId(value)} />
          </FormField>
        </div>
        {!machine ? <p className="rail-hint">仅可同步到当前账户下支持配置同步的设备。</p> : !supportedMachine ? <Notice>设备当前不可同步，请检查在线状态与设备端版本。</Notice> : null}
        {supportedMachine && harness?.available ? <Button variant="quiet" size="sm" disabled={pending} onClick={() => {
          setPreview(null)
          setTargets([])
          targetsRequestRef.current = `${api.identityKey}:${configuration.id}:${configuration.version}:${machineId}:${harnessId}`
          void submit(signal => api.resourceSyncTargets({ machineId, harnessId }, signal))
        }}><RefreshCw size={15} />刷新位置</Button> : null}
        {operation?.action === 'targets' && operation.status === 'succeeded' && !targets.length ? <p className="rail-hint">此 Harness 尚未提供可用的同步位置。</p> : null}
        {bundle && targets.some(item => item.kinds.includes('skill')) && !targets.some(item => item.kinds.includes('skill_bundle')) ? (
          <Notice>此设备仅支持单文件 Skill。请升级 Node 后刷新位置，以安装完整技能包。</Notice>
        ) : null}
        {targets.length ? (
          <FormField label="同步位置" required>
            <SelectControl label="同步位置" value={targetId} placeholder="选择设备支持的位置" disabled={pending} options={targetOptions} onChange={value => { setTargetId(value); setPreview(null); setOperation(null); setError(null) }} />
          </FormField>
        ) : null}
        {error ? <Notice tone="error">{error}{operation?.status === 'pending' ? <button type="button" onClick={() => { setError(null); setPollRevision(value => value + 1) }}>重新查询状态</button> : null}</Notice> : null}
        {pending ? <p role="status" className="sync-progress">{submitting ? '正在提交…' : '设备正在处理，可关闭窗口后继续查看。'}</p> : null}
        {showingPreview && preview?.result ? summary(preview.result) : null}
        {finishedApply && result?.pathLabel ? <p className="rail-hint">已写入位置：{result.pathLabel}</p> : null}
        {result && !result.supported && (!showingPreview || preview?.result !== result) ? result.warnings?.map((warning, index) => <Notice key={index}>{warning}</Notice>) : null}
        {appliedReceipt ? (
          <section className="sync-receipt" aria-label="可恢复的同步收据">
            <strong>上次同步 · 云端版本 {appliedReceipt.resourceVersion ?? receipt?.resourceVersion ?? '未知'}</strong>
            <p>{receiptMachine?.name ?? '原设备'} · {receiptHarnessLabel}</p>
            <p>已保留本次同步前的本地备份，可按需恢复。</p>
            {receiptError ? <Notice tone="error">{receiptError}</Notice> : null}
            {appliedReceipt.result?.backupId ? (
              <Button size="sm" disabled={pending || !canRestore} title={!canRestore ? '需要在线的原设备与有效备份记录' : undefined} onClick={() => setRestoreConfirmOpen(true)}>
                <Undo2 size={15} />恢复备份
              </Button>
            ) : null}
          </section>
        ) : null}
        <div className="dialog-actions">
          <Button variant="quiet" onClick={close}>关闭</Button>
          {finishedApply || operation?.action === 'rollback' && operation.status !== 'pending' ? <Button disabled={pending} onClick={() => { setPreview(null); setOperation(null); setError(null) }}>重新预览</Button> : null}
          {!finishedApply && operation?.action !== 'rollback' ? (
            <>
              <Button disabled={pending || !supportedMachine || !harness?.available || !validTarget} onClick={() => { setPreview(null); void submit(signal => api.resourceSyncPreview({ resourceId: configuration.id, expectedVersion: configuration.version, machineId, harnessId, targetId, scope: 'user' }, signal)) }}>预览变更</Button>
              <Button variant="primary" disabled={pending || !supportedMachine || !harness?.available || !validTarget || preview?.status !== 'succeeded' || preview.result?.supported !== true || preview.result.canApply !== true} onClick={() => { if (preview) void submit(signal => api.resourceSyncApply(preview.id, signal)) }}>确认同步</Button>
            </>
          ) : null}
        </div>
      </div>
    </Modal>
    <ConfirmDialog
      open={restoreConfirmOpen}
      title="恢复同步前的备份？"
      description={`将把设备「${receiptMachine?.name ?? '原设备'}」上的配置恢复为同步前备份，并覆盖当前本地内容。`}
      confirmLabel="确认恢复"
      variant="danger"
      busy={pending}
      onCancel={() => setRestoreConfirmOpen(false)}
      onConfirm={() => {
        setRestoreConfirmOpen(false)
        if (!appliedReceipt) return
        void submit(
          signal => api.resourceSyncRollback(appliedReceipt.id, signal),
          { machineId: appliedReceipt.machineId, harnessId: appliedReceipt.harnessId },
        )
      }}
    />
  </>
}
