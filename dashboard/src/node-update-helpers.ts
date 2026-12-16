import type { Machine, MachineUpdateState } from './types'

export type NodeVersionBadgeTone = 'success' | 'info' | 'warning' | 'neutral' | 'error'

export type NodeVersionBadge = {
  kind: 'up_to_date' | 'outdated' | 'container' | 'disabled' | 'legacy' | 'ready'
  label: string
  tone: NodeVersionBadgeTone
  canOta: boolean
}

export function shortNodeCommit(commit?: string): string | null {
  const trimmed = commit?.trim()
  if (!trimmed) return null
  return trimmed.slice(0, 7)
}

export function isContainerManagedMachine(machine: Pick<Machine, 'kind' | 'k8sNodeConfig' | 'selfUpdateMode'>): boolean {
  return machine.kind === 'kubernetes_cluster' || Boolean(machine.k8sNodeConfig) || machine.selfUpdateMode === 'container'
}

export function supportsBinaryOta(machine: Pick<Machine, 'kind' | 'k8sNodeConfig' | 'selfUpdateMode' | 'selfUpdate'>): boolean {
  return !isContainerManagedMachine(machine) && machine.selfUpdateMode === 'binary' && machine.selfUpdate === true
}

export function isMachineUpdating(machine: Pick<Machine, 'updateStatus'>): boolean {
  return machine.updateStatus === 'pending' || machine.updateStatus === 'downloading' || machine.updateStatus === 'restarting'
}

export function updateStatusLabel(status?: MachineUpdateState): string | null {
  switch (status) {
    case 'pending':
      return '排队等待更新'
    case 'downloading':
      return '正在下载并校验'
    case 'restarting':
      return '正在重启应用新版本'
    case 'failed':
      return '更新失败'
    default:
      return null
  }
}

export function resolveNodeVersionBadge(
  machine: Pick<Machine, 'kind' | 'k8sNodeConfig' | 'version' | 'selfUpdateMode' | 'selfUpdate'>,
  targetVersion?: string,
): NodeVersionBadge {
  if (isContainerManagedMachine(machine)) {
    return {
      kind: 'container',
      label: '容器镜像托管',
      tone: 'neutral',
      canOta: false,
    }
  }
  if (machine.selfUpdateMode === 'disabled') {
    return {
      kind: 'disabled',
      label: '已禁用自更新',
      tone: 'neutral',
      canOta: false,
    }
  }
  if (!supportsBinaryOta(machine)) {
    return {
      kind: 'legacy',
      label: '旧版节点，需先手工升级一次以接入 OTA',
      tone: 'warning',
      canOta: false,
    }
  }
  const target = targetVersion?.trim() ?? ''
  if (!target) {
    return {
      kind: 'ready',
      label: '已接入 OTA',
      tone: 'neutral',
      canOta: false,
    }
  }
  if (machine.version.trim() === target) {
    return {
      kind: 'up_to_date',
      label: '已是最新',
      tone: 'success',
      canOta: false,
    }
  }
  return {
    kind: 'outdated',
    label: `可升级至 ${target}`,
    tone: 'info',
    canOta: true,
  }
}

export function isMachineOtaUpgradable(machine: Machine, targetVersion?: string): boolean {
  if (!machine.online || machine.revoked) return false
  if (isMachineUpdating(machine)) return false
  const badge = resolveNodeVersionBadge(machine, targetVersion)
  return badge.kind === 'outdated' && badge.canOta
}
