import { Boxes, Cable, Container, Globe, Terminal } from 'lucide-react'
import type { DeviceType } from './device-resource-contract'

export const deviceIcons = { ssh: Terminal, kubernetes: Boxes, docker: Container, http: Globe, other: Cable } satisfies Record<DeviceType, typeof Terminal>
export function DeviceIcon({ type, size = 16, strokeWidth = 1.75 }: { type: DeviceType; size?: number; strokeWidth?: number }) {
  const Icon = deviceIcons[type]
  return <Icon size={size} strokeWidth={strokeWidth} aria-hidden="true" />
}
