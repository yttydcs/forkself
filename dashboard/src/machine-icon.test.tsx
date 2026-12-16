import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DeviceIcon } from './device-icon'
import { MachineIcon, machineOS } from './machine-icon'

describe('machine operating-system icons', () => {
  it('recognizes canonical OS names and aliases without depending on capitalization', () => {
    for (const [os, expected] of [[' WINDOWS ', 'windows'], ['win32', 'windows'], ['LINUX', 'linux'], ['Darwin', 'darwin'], ['macOS', 'darwin'], ['android', 'android'], ['iOS', 'ios'], ['FreeBSD', 'freebsd']]) expect(machineOS(os)).toBe(expected)
    expect(machineOS('unknown-system')).toBe('unknown')
  })
  it('uses distinct OS glyphs, consistent stroke width, aria-hidden, and currentColor', () => {
    const view = render(<><MachineIcon os="windows" /><MachineIcon os="linux" /><MachineIcon os="darwin" /><MachineIcon os="unknown" /><DeviceIcon type="ssh" /></>)
    const icons = [...view.container.querySelectorAll('svg')]
    expect(icons.slice(0, 4).map(icon => icon.getAttribute('data-machine-os'))).toEqual(['windows', 'linux', 'darwin', 'unknown'])
    expect(icons.every(icon => icon.getAttribute('aria-hidden') === 'true')).toBe(true)
    expect(icons[0].getAttribute('fill')).toBe('currentColor')
    expect(icons[1].getAttribute('stroke')).toBe('currentColor')
    expect(icons[1].getAttribute('stroke-width')).toBe('1.75')
    expect(icons[2].getAttribute('stroke-width')).toBe('1.75')
    expect(icons[4].getAttribute('stroke-width')).toBe('1.75')
    expect(icons[2].getAttribute('class')).toContain('lucide-apple')
    expect(icons[3].getAttribute('class')).toContain('lucide-monitor')
    expect(new Set(icons.slice(0, 4).map(icon => icon.innerHTML)).size).toBe(4)
  })
})
