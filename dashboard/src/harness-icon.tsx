import { Terminal } from 'lucide-react'
import type { Harness } from './types'
import codex from './assets/harness/codex.svg'
import antigravity from './assets/harness/antigravity.svg'
import claude from './assets/harness/claude.svg'
import opencode from './assets/harness/opencode.svg'
import copilot from './assets/harness/copilot.svg'
import qwen from './assets/harness/qwen.svg'
import pi from './assets/harness/pi.svg'
import './harness-icon.css'

type HarnessIdentity = Pick<Harness, 'id'> & Partial<Pick<Harness, 'name'>>
type HarnessBrand = 'codex' | 'antigravity' | 'claude' | 'opencode' | 'copilot' | 'qwen' | 'pi'

const images: Record<HarnessBrand, string> = { codex, antigravity, claude, opencode, copilot, qwen, pi }
const aliases: Record<string, HarnessBrand> = {
  codex: 'codex', openaicodex: 'codex', codexcli: 'codex',
  antigravity: 'antigravity', antigravitycli: 'antigravity', agy: 'antigravity',
  claude: 'claude', claudeacp: 'claude', claudecode: 'claude', claudecodeacp: 'claude',
  opencode: 'opencode', opencodeacp: 'opencode',
  copilot: 'copilot', copilotcli: 'copilot', githubcopilot: 'copilot', githubcopilotcli: 'copilot',
  qwen: 'qwen', qwencode: 'qwen', qwencli: 'qwen',
  pi: 'pi', picodingagent: 'pi',
}

export function harnessBrand(harness: HarnessIdentity): HarnessBrand | undefined {
  // Profiles may have custom IDs; use an exact known display name, never a protocol guess.
  for (const value of [harness.id, harness.name]) {
    if (!value) continue
    const key = value.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (Object.hasOwn(aliases, key)) return aliases[key]
  }
  return undefined
}

export function HarnessIcon({ harness, size = 16, className = '' }: { harness: HarnessIdentity; size?: number; className?: string }) {
  const brand = harnessBrand(harness)
  const classes = `harness-icon${className ? ` ${className}` : ''}`
  return brand
    ? <img className={classes} src={images[brand]} width={size} height={size} alt="" aria-hidden="true" draggable={false} data-harness-icon={brand} />
    : <Terminal className={classes} size={size} aria-hidden="true" focusable="false" data-harness-icon="generic" />
}
