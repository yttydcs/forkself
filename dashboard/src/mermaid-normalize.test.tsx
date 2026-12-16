import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import mermaid from 'mermaid'
import { MessageMarkdown } from './message-markdown'
import { hasExternalMermaidImage, normalizeMermaidFallback } from './mermaid-normalize'

// jsdom does not implement SVGElement.getBBox; stub a lightweight bounding box so real mermaid@12.4.1 renders full <svg>.
if (typeof SVGElement !== 'undefined' && typeof (SVGElement.prototype as unknown as { getBBox?: unknown }).getBBox !== 'function') {
  Object.defineProperty(SVGElement.prototype, 'getBBox', {
    configurable: true,
    value() {
      return { x: 0, y: 0, width: 120, height: 32 }
    },
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('normalizeMermaidFallback (deterministic pure normalizer)', () => {
  it('normalizes structural Chinese curly quotes without corrupting curly quotes inside valid ASCII strings', () => {
    const source = [
      'flowchart TD',
      '  A[“发起请求”] --> B(“校验参数”)',
      '  B --> C["点击“提交”按钮"]',
    ].join('\n')

    const normalized = normalizeMermaidFallback(source)
    expect(normalized).toBe([
      'flowchart TD',
      '  A["发起请求"] --> B("校验参数")',
      '  B --> C["点击“提交”按钮"]',
    ].join('\n'))
  })

  it('skips YAML frontmatter and comments, splits erDiagram inline aliases without duplicating existing ones, and quotes complex block aliases & labels', () => {
    const source = [
      '---',
      'title: Library ER',
      '---',
      '%% entity relationships',
      'erDiagram',
      '  BOOK["图书"]',
      '  READER["读者"] ||--o{ LOAN["借阅记录"] : 发起借阅',
      '  BOOK["图书"] ||--o{ COPY[图书副本] : “包含”',
      '  MEMBER[读者 档案] {',
      '    int id PK',
      '  }',
    ].join('\n')

    const normalized = normalizeMermaidFallback(source)
    expect(normalized).toBe([
      '---',
      'title: Library ER',
      '---',
      '%% entity relationships',
      'erDiagram',
      '  READER["读者"]',
      '  LOAN["借阅记录"]',
      '  COPY["图书副本"]',
      '  BOOK["图书"]',
      '  READER ||--o{ LOAN : "发起借阅"',
      '  BOOK ||--o{ COPY : "包含"',
      '  MEMBER["读者 档案"] {',
      '    int id PK',
      '  }',
    ].join('\n'))
  })

  it('quotes unsafe flowchart single-bracket nodes while preserving special shapes, edge labels, and directives', () => {
    const source = [
      'flowchart TD',
      '  %% comment with A[foo(x)]',
      '  direction LR',
      '  classDef hot fill:#f00',
      '  A[调用 foo(x)] -->|status: ok| B[返回结果 (OK)]',
      '  B --> C[路径 /api/v1: "read"]',
      '  C --> D[[子流程(keep)]] --> E[(数据库)] --> F[/输入/]',
    ].join('\n')

    const normalized = normalizeMermaidFallback(source)
    expect(normalized).toBe([
      'flowchart TD',
      '  %% comment with A[foo(x)]',
      '  direction LR',
      '  classDef hot fill:#f00',
      '  A["调用 foo(x)"] -->|status: ok| B["返回结果 (OK)"]',
      '  B --> C["路径 /api/v1: &quot;read&quot;"]',
      '  C --> D[[子流程(keep)]] --> E[(数据库)] --> F[/输入/]',
    ].join('\n'))
  })

  it('runs in linear time on adversarial 20KB inputs with unbalanced quotes/brackets, caps oversized inputs, and blocks quoted @{ "img": ... }', () => {
    const adversarialUnclosedBrackets = `flowchart TD\n  ${'a['.repeat(2000)}end`
    const started1 = performance.now()
    expect(normalizeMermaidFallback(adversarialUnclosedBrackets)).toBeNull()
    expect(performance.now() - started1).toBeLessThan(50)

    const adversarial20KB = `flowchart TD\n  A["unclosed ${'B[x] '.repeat(3600)}${'\\"'.repeat(200)} ${'C["'.repeat(400)}`
    expect(adversarial20KB.length).toBeGreaterThan(19_000)
    const started2 = performance.now()
    normalizeMermaidFallback(adversarial20KB)
    expect(performance.now() - started2).toBeLessThan(50)

    const oversized = `flowchart TD\n  A[${'x'.repeat(33_000)}(1)]`
    expect(normalizeMermaidFallback(oversized)).toBeNull()

    expect(hasExternalMermaidImage('flowchart TD\n  A["<img src=https://x.test/a.png>"]')).toBe(true)
    expect(hasExternalMermaidImage('flowchart TD\n  A@{ img: "https://x.test/a.png" }')).toBe(true)
    expect(hasExternalMermaidImage('flowchart TD\n  A@{ "img": "https://x.test/a.png" }')).toBe(true)
    expect(hasExternalMermaidImage("flowchart TD\n  A@{ 'img': 'https://x.test/a.png' }")).toBe(true)
    expect(hasExternalMermaidImage('flowchart TD\n  A[Docs https://example.com]')).toBe(false)
  })

  it('ignores braces inside ER aliases, preserves frontmatter/comment curly quotes, and supports Unicode IDs and spaced flowchart brackets', () => {
    const erWithBraceAlias = [
      '---',
      'title: “保持原样”',
      '---',
      '%% 注释 : “不改”',
      'erDiagram',
      '  READER["读者 {VIP}"]',
      '  用户["普通用户"] ||--o{ 订单["交易记录"] : 发起下单',
    ].join('\n')

    expect(normalizeMermaidFallback(erWithBraceAlias)).toBe([
      '---',
      'title: “保持原样”',
      '---',
      '%% 注释 : “不改”',
      'erDiagram',
      '  用户["普通用户"]',
      '  订单["交易记录"]',
      '  READER["读者 {VIP}"]',
      '  用户 ||--o{ 订单 : "发起下单"',
    ].join('\n'))

    const unicodeSpacedFlow = [
      'flowchart TD',
      '  用户节点 [调用 foo(x)] --> A [返回结果 (OK)]',
    ].join('\n')

    expect(normalizeMermaidFallback(unicodeSpacedFlow)).toBe([
      'flowchart TD',
      '  用户节点 ["调用 foo(x)"] --> A ["返回结果 (OK)"]',
    ].join('\n'))
  })
})

describe('MermaidBlock real mermaid@12.4.1 fallback rendering (no mock)', () => {
  it('renders real SVG for erDiagram with inline Chinese aliases and attribute block while preserving original source for code view & copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    const rawEr = [
      'erDiagram',
      '  READER["读者"] ||--o{ LOAN["借阅记录"] : "发起"',
      '  COPY["图书副本"] ||--o{ LOAN : "出现在"',
      '  READER {',
      '    int reader_id PK',
      '  }',
    ].join('\n')

    // Confirm real mermaid@12.4.1 natively rejects the raw LLM syntax before fallback.
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true })
    await expect(mermaid.parse(rawEr)).rejects.toThrow()

    const view = render(<MessageMarkdown text={`\`\`\`mermaid\n${rawEr}\n\`\`\``} />)

    await waitFor(
      () => expect(view.container.querySelector('.markdown-mermaid-diagram svg')).toBeTruthy(),
      { timeout: 10_000 },
    )
    expect(screen.getByText('已自动兼容语法')).toBeTruthy()
    expect(view.container.querySelector('[title]')).toBeNull()

    // Code toggle shows untouched original source and hides repaired indicator.
    fireEvent.click(screen.getByRole('button', { name: '切换为代码' }))
    expect(screen.queryByText('已自动兼容语法')).toBeNull()
    expect(view.container.querySelector('pre code')?.textContent).toBe(`${rawEr}\n`)

    // Copy writes original untouched source.
    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))
    await screen.findByRole('button', { name: '代码已复制' })
    expect(writeText).toHaveBeenCalledWith(`${rawEr}\n`)
  }, 15_000)

  it('renders real SVG for erDiagram with unquoted Chinese relation labels and curly quotes', async () => {
    const rawEr = [
      'erDiagram',
      '  USER[“用户”] ||--o{ ORDER[“订单”] : 创建订单',
      '  ORDER ||--|{ ITEM : “包含商品”',
    ].join('\n')

    const view = render(<MessageMarkdown text={`\`\`\`mermaid\n${rawEr}\n\`\`\``} />)

    await waitFor(
      () => expect(view.container.querySelector('.markdown-mermaid-diagram svg')).toBeTruthy(),
      { timeout: 10_000 },
    )
    expect(screen.getByText('已自动兼容语法')).toBeTruthy()
  }, 15_000)

  it('renders real SVG for flowchart TD with unquoted function-call parentheses in node labels', async () => {
    const rawFlow = [
      'flowchart TD',
      '  A[调用 foo(x)] --> B[返回结果 (OK)]',
    ].join('\n')

    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true })
    await expect(mermaid.parse(rawFlow)).rejects.toThrow()

    const view = render(<MessageMarkdown text={`\`\`\`mermaid\n${rawFlow}\n\`\`\``} />)

    await waitFor(
      () => expect(view.container.querySelector('.markdown-mermaid-diagram svg')).toBeTruthy(),
      { timeout: 10_000 },
    )
    expect(screen.getByText('已自动兼容语法')).toBeTruthy()
  }, 15_000)

  it('falls back cleanly to source with error status on irremediably broken syntax', async () => {
    const broken = 'erDiagram\n  ||||'
    const view = render(<MessageMarkdown text={`\`\`\`mermaid\n${broken}\n\`\`\``} />)

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })

    await waitFor(
      () => expect(screen.getByText('语法无法解析，已显示源码')).toBeTruthy(),
      { timeout: 10_000 },
    )
    expect(view.container.querySelector('.markdown-mermaid-diagram')).toBeNull()
    expect(screen.queryByText('已自动兼容语法')).toBeNull()
    expect(screen.queryByRole('button', { name: '切换为代码' })).toBeNull()
    expect(view.container.querySelector('pre code')?.textContent).toBe(`${broken}\n`)
  }, 15_000)
})
