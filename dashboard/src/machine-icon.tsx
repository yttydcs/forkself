import { Apple, Bot, Boxes, Flame, Monitor, Smartphone } from 'lucide-react'
import type { Machine, MachineKind } from './types'

export function machineOS(os: string): string {
  const value = os.trim().toLowerCase()
  if (value === 'windows' || value === 'win32' || value === 'win64') return 'windows'
  if (value === 'linux') return 'linux'
  if (value === 'darwin' || value === 'macos' || value === 'mac') return 'darwin'
  if (['android', 'ios', 'freebsd', 'openbsd', 'netbsd'].includes(value)) return value
  return 'unknown'
}

export function clusterReplicaSummary(
  machine: Pick<Machine, 'kind' | 'online' | 'revoked' | 'capacity' | 'clusterConfig' | 'clusterStatus'>,
): string | null {
  if (machine.kind !== 'kubernetes_cluster') return null
  const ready = machine.clusterStatus?.readyReplicas ?? 0
  const max = machine.clusterConfig?.maxReplicas ?? machine.capacity
  const isOnline = machine.online && !machine.revoked
  if (isOnline && ready === 0) return `待命 · 0/${max} Pod`
  return `弹性集群 · ${ready}/${max} Pod`
}

export function MachineIcon({
  os,
  kind,
  size = 16,
  strokeWidth = 1.75,
  className,
}: {
  os: string
  kind?: MachineKind
  size?: number
  strokeWidth?: number
  className?: string
}) {
  if (kind === 'kubernetes_cluster') {
    return (
      <Boxes
        width={size}
        height={size}
        size={size}
        strokeWidth={strokeWidth}
        className={className}
        aria-hidden={true}
        data-machine-os="kubernetes"
        data-machine-kind="kubernetes_cluster"
      />
    )
  }
  const system = machineOS(os)
  const props = { width: size, height: size, className, 'aria-hidden': true as const, 'data-machine-os': system }
  if (system === 'windows') return <svg {...props} viewBox="0 0 24 24" fill="currentColor"><path d="M3 4.5 10.5 3.5v8H3Zm9-1.3L21 2v9.5h-9ZM3 13h7.5v8L3 20Zm9 0h9v9l-9-1.2Z" /></svg>
  if (system === 'linux') return <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"><path d="M8.5 9V6a3.5 3.5 0 0 1 7 0v3c.7 1 2.5 4.2 2.5 6.5a6 6 0 0 1-12 0c0-2.3 1.8-5.5 2.5-6.5Z" /><path d="m10 8 2 1.5L14 8M8.5 11c-2 2.5-2 5.5 0 7m7-7c2 2.5 2 5.5 0 7M8.5 20 4 22h5m6.5-2 4.5 2h-5" /><circle cx="10.5" cy="6" r=".5" fill="currentColor" stroke="none" /><circle cx="13.5" cy="6" r=".5" fill="currentColor" stroke="none" /></svg>
  const Icon = system === 'darwin' ? Apple : system === 'android' ? Bot : system === 'ios' ? Smartphone : system.endsWith('bsd') ? Flame : Monitor
  return <Icon {...props} size={size} strokeWidth={strokeWidth} />
}
