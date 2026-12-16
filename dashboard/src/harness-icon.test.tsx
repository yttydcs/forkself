import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { HarnessIcon, harnessBrand } from './harness-icon'

describe('Harness branding', () => {
  it.each(['codex', 'antigravity', 'claude', 'opencode', 'copilot', 'qwen', 'pi'])('uses a local decorative icon for %s', (id) => {
    const { container } = render(<button><HarnessIcon harness={{ id }} />{id}</button>)
    const icon = container.querySelector('img')!
    expect(icon.dataset.harnessIcon).toBe(id)
    expect(icon.getAttribute('src')).not.toMatch(/^https?:/)
    expect(icon.getAttribute('alt')).toBe('')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('button', { name: id })).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('recognizes a known name with a custom profile ID, without matching unrelated names', () => {
    expect(harnessBrand({ id: 'local-agent', name: 'Antigravity CLI' })).toBe('antigravity')
    expect(harnessBrand({ id: 'local-agent', name: 'Pi Coding Agent' })).toBe('pi')
    expect(harnessBrand({ id: 'agy' })).toBe('antigravity')
    expect(harnessBrand({ id: 'github-copilot' })).toBe('copilot')
    expect(harnessBrand({ id: 'my-pipeline', name: 'Custom ACP' })).toBeUndefined()
    expect(harnessBrand({ id: '__proto__' })).toBeUndefined()
  })

  it('retains a neutral icon for custom Harnesses and explicit dimensions', () => {
    const { container } = render(<HarnessIcon harness={{ id: 'custom-agent' }} size={20} />)
    const icon = container.querySelector('svg')!
    expect(icon.dataset.harnessIcon).toBe('generic')
    expect(icon.getAttribute('width')).toBe('20')
    expect(icon.getAttribute('height')).toBe('20')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
  })
})
