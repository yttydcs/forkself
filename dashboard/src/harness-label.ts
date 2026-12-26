import type { Harness } from './types'

export const codexDesktopApprovalHint = 'Codex 可通过 Computer Use 操作任意桌面应用，无需逐次确认。'

export function autoApproveHint(enabled: boolean, protocol?: Harness['protocol']): string {
  const state = enabled ? '跳过审批已开启。' : '开启后，'
  const desktop = protocol === 'codex-app-server' ? codexDesktopApprovalHint : ''
  return `${state}ForkSelf 会自动批准当前和后续的工具请求，包括执行命令和修改文件。此设置独立于原生模式。${desktop}`
}

const cliNames = new Map([
  ['codex-app-server:Codex', 'Codex CLI'],
  ['pi-rpc:Pi', 'Pi CLI'],
  ['acp:OpenCode', 'OpenCode CLI'],
  ['acp:Qwen Code', 'Qwen Code CLI'],
])

function displayName(harness: Harness): string {
  // Only known CLI names are normalized; custom names and protocol alone are not identities.
  return cliNames.get(`${harness.protocol}:${harness.name}`) ?? harness.name
}

export function harnessLabel(harness: Harness, siblings: readonly Harness[]): string {
  const name = displayName(harness)
  return siblings.some(value => value.id !== harness.id && displayName(value) === name) ? `${name} (${harness.id})` : name
}
