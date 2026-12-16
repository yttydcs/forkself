import { describe, expect, it } from 'vitest'
import { formatConfigurationJSON } from './configuration-editor-format'

describe('configuration JSON formatting', () => {
  it('formats structure while preserving large integers, number spelling, duplicate keys and quoted punctuation', () => {
    const source = '{"large":9007199254740993,"minus":-0,"exp":1e999,"same":1,"same":2,"text":"a,b:[x]\\""}'
    const result = formatConfigurationJSON(source)
    expect(result).toContain('"large": 9007199254740993')
    expect(result).toContain('"minus": -0')
    expect(result).toContain('"exp": 1e999')
    expect(result.match(/"same"/g)).toHaveLength(2)
    expect(result).toContain('"text": "a,b:[x]\\""')
    expect(result).toContain('\n  ')
  })
  it('keeps empty containers compact and permits valid primitive JSON', () => {
    expect(formatConfigurationJSON('{"empty":[],"object":{}}')).toBe('{\n  "empty": [],\n  "object": {}\n}')
    expect(formatConfigurationJSON('  "plain value"  ')).toBe('"plain value"')
  })
  it('rejects malformed JSON instead of discarding its invalid portion', () => {
    expect(() => formatConfigurationJSON('{"valid":1, trailing}')).toThrow(SyntaxError)
  })
  it('bounds indentation depth before it can expand a small deeply nested document', () => {
    const nested = '['.repeat(300) + '0' + ']'.repeat(300)
    expect(() => formatConfigurationJSON(nested)).toThrow(/256/)
  })
  it('bounds output growth even when the source and nesting depth are within their limits', () => {
    const source = '['.repeat(128) + '[' + Array(5000).fill('0').join(',') + ']' + ']'.repeat(128)
    expect(source.length).toBeLessThan(262144)
    expect(() => formatConfigurationJSON(source)).toThrow(/1048576/)
  })
})
