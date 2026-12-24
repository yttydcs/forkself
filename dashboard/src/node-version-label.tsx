import type { NodeVersionBadge } from './node-update-helpers'
import { Tooltip } from './ui'

export function NodeVersionLabel({ badge }: { badge: NodeVersionBadge }) {
  return (
    <Tooltip content={badge.detail}>
      <span className={`node-version-badge node-version-badge-${badge.tone}`}>{badge.label}</span>
    </Tooltip>
  )
}
