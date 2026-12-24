import type { Machine, MachineUpdateState } from './types'

export type NodeVersionBadgeTone = 'success' | 'info' | 'warning' | 'neutral' | 'error'

export type NodeVersionBadge = {
  kind: 'current' | 'available' | 'different' | 'unknown'
  label: string
  detail: string
  tone: NodeVersionBadgeTone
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

function releaseId(value?: string): string {
  const id = value?.trim() ?? ''
  return /^(dev|local|unknown|latest)$/i.test(id) ? '' : id
}

function sameCommit(a: string, b: string): boolean {
  if (a === b) return true
  // Only hexadecimal Git IDs can safely be compared as short/full pairs.
  const gitId = /^[a-f\d]{7,64}$/i
  return gitId.test(a) && gitId.test(b) &&
    (a.toLowerCase().startsWith(b.toLowerCase()) || b.toLowerCase().startsWith(a.toLowerCase()))
}

export function otaTargetWarning(targetVersion?: string): string {
  const release = releaseId(import.meta.env.VITE_APP_VERSION)
  const target = targetVersion?.trim()
  return release && target && release !== target
    ? `更新目标 ${target} 与工作台 ${release} 不同，切换前请确认是否需要回退。`
    : ''
}

export function imageTag(image?: string): string {
  const name = image?.trim().split('/').at(-1)
  // A digest pins the image regardless of any tag written alongside it.
  if (!name || name.includes('@')) return ''
  return name.match(/^[^:]+:([\w][\w.-]*)$/)?.[1] ?? ''
}

export function resolveImageVersionBadge(image?: string): NodeVersionBadge {
  const version = releaseId(imageTag(image))
  const release = releaseId(import.meta.env.VITE_APP_VERSION)
  if (!version || !release) {
    return { kind: 'unknown', label: '镜像版本未知', tone: 'neutral', detail: '无法用镜像标签核对工作台版本。请检查镜像配置。' }
  }
  const detail = `仅对比配置的镜像标签和工作台 ${release}，运行中的容器可能还未切换。`
  return version === release
    ? { kind: 'current', label: '镜像标签一致', tone: 'success', detail }
    : { kind: 'different', label: '镜像标签不同', tone: 'warning', detail }
}

export function resolveNodeVersionBadge(machine: Machine, targetVersion?: string): NodeVersionBadge {
  if (machine.kind === 'kubernetes_cluster') return resolveImageVersionBadge(machine.clusterConfig?.image)

  const release = releaseId(import.meta.env.VITE_APP_VERSION)
  const target = supportsBinaryOta(machine) ? releaseId(targetVersion) : ''
  const version = releaseId(machine.version)
  const reference = release || target
  const comparison = release ? `工作台 ${release}` : target ? `更新目标 ${target}` : '没有可核对的版本'
  const mode = isContainerManagedMachine(machine) ? '由容器镜像管理'
    : machine.selfUpdateMode === 'disabled' ? '已禁用自更新'
    : !supportsBinaryOta(machine) ? '未接入在线更新'
    : otaTargetWarning(targetVersion)
  const detail = [machine.online ? '' : '上次连接时上报', comparison, mode].filter(Boolean).join(' · ')
  if (!version || !reference) {
    return { kind: 'unknown', label: version ? '版本未核对' : '版本未知', tone: 'neutral', detail }
  }
  if (version === reference) {
    const nodeCommit = releaseId(machine.nodeCommit)
    const appCommit = releaseId(import.meta.env.VITE_APP_COMMIT)
    if (release && appCommit && nodeCommit && !sameCommit(appCommit, nodeCommit)) {
      return { kind: 'different', label: '构建不同', tone: 'warning', detail: `同一版本的提交不同，工作台提交 ${appCommit} · ${detail}` }
    }
    return { kind: 'current', label: release ? '与工作台一致' : '已是目标版本', tone: 'success', detail }
  }
  if (target === reference && isMachineOtaUpgradable(machine, target)) {
    return { kind: 'available', label: `可更新至 ${target}`, tone: 'info', detail }
  }
  return { kind: 'different', label: '版本不同', tone: 'warning', detail }
}

export function isMachineOtaUpgradable(machine: Machine, targetVersion?: string): boolean {
  const target = targetVersion?.trim()
  return Boolean(target && target !== machine.version.trim() && machine.online &&
    !machine.revoked && !isMachineUpdating(machine) && supportsBinaryOta(machine))
}
