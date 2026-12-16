import type { Harness } from './types'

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
