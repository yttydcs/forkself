import { describe, expect, it } from 'vitest'
import { harnessLabel } from './harness-label'
import type { Harness } from './types'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }
function harness(name: string, protocol: Harness['protocol'], id = name): Harness {
  return { id, name, protocol, available: true, capabilities }
}

describe('Harness labels', () => {
  it.each([
    ['Codex', 'codex-app-server', 'Codex CLI'],
    ['Pi', 'pi-rpc', 'Pi CLI'],
    ['OpenCode', 'acp', 'OpenCode CLI'],
    ['Qwen Code', 'acp', 'Qwen Code CLI'],
  ] as const)('identifies the known %s CLI without changing its profile identity', (name, protocol, expected) => {
    const profile = harness(name, protocol, 'personal-profile')
    expect(harnessLabel(profile, [profile])).toBe(expected)
    expect(profile).toMatchObject({ id: 'personal-profile', name, protocol })
  })

  it.each([
    ['Codex CLI', 'codex-app-server'],
    ['Pi CLI', 'pi-rpc'],
    ['Antigravity CLI', 'acp'],
    ['Copilot CLI', 'acp'],
    ['Claude ACP', 'acp'],
    ['Team assistant', 'acp'],
    ['Pi', 'acp'],
    ['Custom Codex', 'codex-app-server'],
  ] as const)('preserves the explicit name %s on %s', (name, protocol) => {
    expect(harnessLabel(harness(name, protocol, 'codex'), [])).toBe(name)
  })

  it('disambiguates profiles whose displayed CLI names collide, including an existing suffix', () => {
    const first = harness('Codex', 'codex-app-server', 'home')
    const second = harness('Codex CLI', 'codex-app-server', 'work')
    expect(harnessLabel(first, [first, second])).toBe('Codex CLI (home)')
    expect(harnessLabel(second, [first, second])).toBe('Codex CLI (work)')
  })

  it('retains duplicate custom profile disambiguation', () => {
    const first = harness('Team assistant', 'acp', 'home')
    const second = harness('Team assistant', 'acp', 'work')
    expect(harnessLabel(first, [first, second])).toBe('Team assistant (home)')
  })
})
