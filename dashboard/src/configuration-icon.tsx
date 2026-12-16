import { ListChecks, Plug, Settings2, Sparkles, Terminal, Wrench } from 'lucide-react'
import type { ConfigurationCategory } from './resource-contract'

const icons = { skill: Sparkles, instructions: ListChecks, mcp: Plug, harness: Wrench, command: Terminal, general: Settings2 } satisfies Record<ConfigurationCategory, typeof Sparkles>
export function ConfigurationIcon({ category, size = 15 }: { category: ConfigurationCategory; size?: number }) {
  const Icon = icons[category]
  return <Icon size={size} aria-hidden="true" />
}
