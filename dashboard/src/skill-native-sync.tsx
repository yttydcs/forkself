import { useState } from 'react'
import { MonitorDown } from 'lucide-react'
import type { PlatformApi } from './api'
import type { CloudSkillDetail } from './cloud-skill-contract'
import { ConfigurationSyncPolicyPanel, type ManualSyncTarget } from './configuration-sync-policy'
import { ResourceSync, type SavedSyncReceipt } from './resource-sync'
import type { SyncConfiguration } from './resource-sync-contract'
import { inlineSyncLimit } from './resource-sync-contract'
import type { Machine } from './types'
import { DiscardConfirmDialog, Modal } from './ui'
import { UIButton } from '@/components/ui'

type Props = {
  api: PlatformApi
  skill: CloudSkillDetail
  machines: Machine[]
  active: boolean
  disabled: boolean
  pending: boolean
  onPendingChange: (value: boolean) => void
  receipt?: SavedSyncReceipt
  onReceiptChange: (receipt: SavedSyncReceipt | null) => void
}

export function SkillNativeSync({ api, skill, machines, active, disabled, pending, onPendingChange, receipt, onReceiptChange }: Props) {
  const [open, setOpen] = useState(false)
  const [manual, setManual] = useState(false)
  const [selection, setSelection] = useState<ManualSyncTarget | null>(null)
  const [dirty, setDirty] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [revision, setRevision] = useState(0)
  const { id, name, version, size, fileCount } = skill
  const configuration: SyncConfiguration = {
    id, name, version, size,
    kind: skill.skillBundle || fileCount > 1 || size > inlineSyncLimit ? 'skill_bundle' : 'skill',
  }
  function openManual(target?: ManualSyncTarget) {
    if (!pending) setSelection(target ?? null)
    setManual(true)
  }
  return <>
    <UIButton
      size="sm" variant="outline" disabled={disabled}
      title={disabled ? '请先保存当前修改或等待操作完成' : '将完整技能包安装到设备的客户端'}
      onClick={() => { setOpen(true); if (pending) openManual() }}
    >
      <MonitorDown size={14} aria-hidden="true" />{pending ? '查看同步任务' : '原生安装'}
    </UIButton>
    {open && active ? <Modal title={'原生安装 · ' + name} wide close={() => dirty ? setDiscard(true) : setOpen(false)}>
      <div className="dialog-body resource-sync-body">
        <p className="rail-hint">安装后，客户端可在所有项目中使用这个 Skill。包内 {fileCount} 个文件将一起同步。停用云端调用不会卸载设备上的副本。</p>
        <ConfigurationSyncPolicyPanel
          api={api}
          autoSyncLabel="自动同步此 Skill"
          configuration={configuration}
          machines={machines}
          active={!manual}
          onDirtyChange={setDirty}
          refreshRevision={revision}
          manualSyncPending={pending}
          onOpenManualSync={openManual}
        />
      </div>
    </Modal> : null}
    <ResourceSync
      api={api}
      configuration={configuration}
      machines={machines}
      open={open && manual && active}
      initialSelection={selection}
      close={() => setManual(false)}
      onPendingChange={onPendingChange}
      receipt={receipt}
      onReceiptChange={onReceiptChange}
      onSynced={() => setRevision(value => value + 1)}
    />
    <DiscardConfirmDialog
      open={discard && active}
      title="放弃未保存的同步设置？"
      description="已安装的文件不受影响。"
      confirmLabel="放弃并关闭"
      onConfirm={() => { setDiscard(false); setOpen(false) }}
      onCancel={() => setDiscard(false)}
    />
  </>
}
