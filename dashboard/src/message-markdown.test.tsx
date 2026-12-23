import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Markdown from 'react-markdown'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MessageMarkdown } from './message-markdown'

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}))

vi.mock('mermaid', () => ({
  default: mermaidMock,
}))
vi.mock('react-markdown', { spy: true })

afterEach(() => {
  mermaidMock.initialize.mockReset()
  mermaidMock.render.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('message Markdown', () => {
  it('only parses the changed message when another pane receives a delta or the draft changes', () => {
    const history = (tail: string) => <>
      <MessageMarkdown text="问题" references={[]} onOpenReference={vi.fn()} />
      <MessageMarkdown text="**历史回答**" references={[]} delivery={{ files: [], resolveUrl: vi.fn(), retrieve: vi.fn(), onPreview: vi.fn() }}
        onOpenReference={vi.fn()} onOpenResource={vi.fn()} />
      <MessageMarkdown text={tail} active references={[]} onOpenReference={vi.fn()} />
    </>
    const view = render(history('当前'))
    vi.mocked(Markdown).mockClear()
    view.rerender(history('当前'))
    expect(Markdown).not.toHaveBeenCalled()
    view.rerender(history('当前消息'))
    expect(vi.mocked(Markdown).mock.calls.map(([props]) => props.children)).toEqual(['当前消息'])
    expect(view.container.querySelector('strong')?.textContent).toBe('历史回答')
  })

  it('keeps the current actions and link targets without parsing equivalent reference and file lists again', () => {
    const text = '@报告 [文件](chart.png) [表格](aib://table/tbl_demo) [下载](data.json)'
    const ref = { kind: 'memory' as const, id: 'first', label: '报告' }
    const file = { assetId: 'real', name: 'chart.png', mediaType: 'image/png', previewable: true }
    const actions = () => ({ onOpenReference: vi.fn(), onOpenResource: vi.fn() })
    const delivery = () => ({ files: [{ ...file }], onPreview: vi.fn(), resolveUrl: vi.fn(), retrieve: vi.fn().mockResolvedValue(file) })
    const previous = actions()
    const firstDelivery = delivery()
    const view = render(<MessageMarkdown text={text} references={[ref]} delivery={firstDelivery} {...previous} />)
    const target = screen.getByRole('button', { name: '报告' })
    fireEvent.pointerDown(target)
    const current = actions()
    const nextDelivery = delivery()
    vi.mocked(Markdown).mockClear()
    view.rerender(<MessageMarkdown text={text} references={[{ ...ref }]} delivery={nextDelivery} {...current} />)
    expect(Markdown).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '报告' })).toBe(target)
    fireEvent.click(target)
    fireEvent.click(screen.getByRole('button', { name: '表格' }))
    fireEvent.click(screen.getByRole('button', { name: '文件' }))
    expect(current.onOpenReference).toHaveBeenCalledExactlyOnceWith(ref)
    expect(current.onOpenResource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resourceId: 'tbl_demo' }))
    expect(nextDelivery.onPreview).toHaveBeenCalledExactlyOnceWith(file)
    expect(previous.onOpenReference).not.toHaveBeenCalled()
    expect(previous.onOpenResource).not.toHaveBeenCalled()
    expect(firstDelivery.onPreview).not.toHaveBeenCalled()

    const updated = { ...ref, id: 'updated' }
    view.rerender(<MessageMarkdown text={text} references={[updated]} delivery={nextDelivery} {...current} />)
    fireEvent.click(screen.getByRole('button', { name: '报告' }))
    expect(current.onOpenReference).toHaveBeenLastCalledWith(updated)
    view.rerender(<MessageMarkdown text={text} references={[updated]} delivery={nextDelivery} {...current} readOnly />)
    expect(screen.queryByRole('button', { name: '表格' })).toBeNull()
    expect(screen.queryByRole('button', { name: '从设备获取 data.json' })).toBeNull()
    expect(screen.getByText('仅在执行设备上')).toBeTruthy()
    view.rerender(<MessageMarkdown text={text} references={[updated]} delivery={{ ...nextDelivery, files: [] }} {...current} />)
    expect(screen.getByRole('button', { name: '从设备获取 chart.png' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '从设备获取 data.json' })).toBeTruthy()
  })

  it('rechecks attachment matches when the same names are reordered or become ambiguous', () => {
    const chart = { assetId: 'chart', name: 'chart.png', mediaType: 'image/png', previewable: true }
    const other = { ...chart, assetId: 'other', name: 'other.png' }
    const onPreview = vi.fn()
    const show = (files: typeof chart[]) => <MessageMarkdown text="[图表](chart.png)" delivery={{ files, resolveUrl: vi.fn(), onPreview }} />
    const view = render(show([chart, other]))
    view.rerender(show([other, chart]))
    fireEvent.click(screen.getByRole('button', { name: '图表' }))
    expect(onPreview).toHaveBeenCalledExactlyOnceWith(chart)
    view.rerender(show([{ ...other, name: chart.name }, chart]))
    expect(screen.getByText('仅在执行设备上')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '图表' })).toBeNull()
  })

  it.each([
    'file:///C:/Users/dev/.gemini/antigravity-cli/brain/native-session/图%20表.png',
    'C:/tmp/图%20表.png', 'C:\\tmp\\图%20表.png', '/tmp/图%20表.png', 'reports/图%20表.png',
  ])(
    'safely resolves a delivered image referenced as %s without turning remote images into local actions',
    (destination) => {
      const file = { assetId: 'real', name: '图 表.png', mediaType: 'image/png', previewable: true }
      const delivery = { files: [file], onPreview: vi.fn(), resolveUrl: vi.fn(() => '/verified/real') }
      const view = render(<MessageMarkdown delivery={delivery} text={[
        '![图表](' + destination + ')',
        '[查看图表](' + destination + '#section)',
        '![外部](https://tracker.invalid/图%20表.png)',
        '[不可读](file:///root/../图%20表.png) [空](file:///broken/%GG.png)',
        '[网络](file://server/share/图%20表.png)',
        '> [引用](file:///elsewhere/图%20表.png)',
        '`[代码](file:///elsewhere/图%20表.png)`',
      ].join('\n\n')} />)
      expect(view.container.querySelectorAll('img')).toHaveLength(1)
      expect(screen.getByRole('img', { name: '图表' }).getAttribute('src')).toBe('/verified/real')
      expect(screen.getByRole('link', { name: '外部' }).getAttribute('href')).toMatch(/^https:\/\/tracker\.invalid\//)
      expect(screen.getAllByText('仅在执行设备上')).toHaveLength(4)
      expect(screen.getByRole('button', { name: '查看图表' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '图表' }))
      expect(delivery.onPreview).toHaveBeenCalledExactlyOnceWith(file)
      expect(delivery.resolveUrl).toHaveBeenCalledWith('real', true)
    },
  )

  it('rejects ambiguous, quoted and remote targets and retrieves a safe local basename only on click', async () => {
    const file = { assetId: 'real', name: 'audit.json', mediaType: 'text/plain', size: 42 }
    const retrieve = vi.fn().mockRejectedValueOnce(new Error('设备暂时离线')).mockResolvedValueOnce(file)
    const delivery = { files: [], retrieve, onPreview: vi.fn(), resolveUrl: vi.fn() }
    const text = [
      '[报告](file:///C:/private/audit.json#L2)', '[脚本](./a/run.mjs) [脚本](./b/run.mjs)',
      '[穿越](../notes.md)', '[远程](https://example.com/doc.md)', '> [引用](./q.md)', '`[代码](./x.json)`',
    ].join('\n\n')
    const view = render(<MessageMarkdown text={text} delivery={delivery} />)
    expect(view.container.innerHTML).not.toContain('C:/private')
    expect(screen.getAllByRole('button', { name: /从设备获取/ })).toHaveLength(1)
    expect(retrieve).not.toHaveBeenCalled()
    const button = screen.getByRole('button', { name: '从设备获取 audit.json' })
    expect(button.textContent).toContain('audit.json')
    fireEvent.click(button)
    expect((await screen.findByRole('alert')).textContent).toContain('设备暂时离线')
    fireEvent.click(screen.getByRole('button', { name: '重试获取 audit.json' }))
    await waitFor(() => expect(delivery.onPreview).toHaveBeenCalledExactlyOnceWith(file))
    expect(retrieve).toHaveBeenLastCalledWith('audit.json')
  })

  it('keeps pressed delivery links alive while focus moves between workspace panes', () => {
    const file = { assetId: 'chart', name: 'chart.png', mediaType: 'image/png', previewable: true }
    const text = '[看图](chart.png) ![图表](chart.png)'
    const delivery = { files: [file], onPreview: vi.fn(), resolveUrl: vi.fn() }
    const view = render(<MessageMarkdown text={text} delivery={delivery} />)
    const link = screen.getByRole('button', { name: '看图' })
    const image = screen.getByRole('button', { name: '图表' })
    fireEvent.pointerDown(link)
    const onPreview = vi.fn()
    view.rerender(<MessageMarkdown text={text} delivery={{ ...delivery, onPreview }} />)
    expect(screen.getByRole('button', { name: '看图' })).toBe(link)
    expect(screen.getByRole('button', { name: '图表' })).toBe(image)
    fireEvent.click(link)
    expect(onPreview).toHaveBeenCalledExactlyOnceWith(file)
    expect(delivery.onPreview).not.toHaveBeenCalled()
  })

  it('keeps extensionless device paths quiet and explains them on hover or keyboard focus', async () => {
    const delivery = { files: [], retrieve: vi.fn(), onPreview: vi.fn(), resolveUrl: vi.fn() }
    const text = [
      '[整理资料](file:///C:/private/.agents/skills/collect-data)',
      '[审查](file:///home/private/审查/)',
      '[工具](D:/private/tool)',
    ].join(' · ')
    const { container } = render(<MessageMarkdown text={text} delivery={delivery} />)
    expect(container.textContent).toBe('整理资料 · 审查 · 工具')
    expect(container.querySelectorAll('.markdown-local-path')).toHaveLength(3)
    expect(container.querySelector('a, button, img')).toBeNull()
    expect(container.innerHTML).not.toMatch(/private|file:|collect-data/)
    const trigger = screen.getByText('整理资料')
    expect(trigger.tabIndex).toBe(0)
    fireEvent.mouseEnter(trigger)
    expect((await screen.findByRole('tooltip')).textContent).toBe('执行设备上的路径，未作为附件提供')
    fireEvent.mouseLeave(trigger)
    fireEvent.focus(screen.getByText('审查'))
    expect((await screen.findByRole('tooltip')).id).toBe(screen.getByText('审查').getAttribute('aria-describedby'))
    expect(delivery.retrieve).not.toHaveBeenCalled()
    expect(delivery.resolveUrl).not.toHaveBeenCalled()
  })

  it('keeps explicit device hints for restricted, unsafe, ambiguous and file targets', () => {
    const delivery = { files: [], retrieve: vi.fn(), onPreview: vi.fn(), resolveUrl: vi.fn() }
    const path = '[目录](file:///home/private/tool)'
    const view = render(<MessageMarkdown text={path} delivery={delivery} readOnly />)
    expect(screen.getByText('仅在执行设备上')).toBeTruthy()
    view.rerender(<MessageMarkdown text={path} delivery={{ ...delivery, retrieve: undefined }} />)
    expect(screen.getByText('仅在执行设备上')).toBeTruthy()
    const targets = [
      '[甲](file:///home/private/a/tool)', '[乙](file:///home/private/b/tool)',
      '[网络](file://remote/private/tool)', '[非法](file:///home/../private/bin)',
      '[文件](file:///home/private/data%2Ebin)', '![图片](file:///home/private/photo)',
      '> [引用](file:///home/private/quoted)',
    ]
    view.rerender(<MessageMarkdown text={targets.join('\n\n')} delivery={delivery} />)
    expect(screen.getAllByText('仅在执行设备上')).toHaveLength(targets.length)
    expect(view.container.querySelector('a, button, img, .markdown-local-path')).toBeNull()
    expect(view.container.innerHTML).not.toContain('private')
    expect(delivery.retrieve).not.toHaveBeenCalled()
  })

  it('shows a device-only hint on standalone local Markdown images', () => {
    const view = render(<MessageMarkdown text="![图表](file:///home/private/chart.png)" />)
    expect(screen.getByText('仅在执行设备上')).toBeTruthy()
    expect(view.container.textContent).toContain('图表')
    expect(view.container.querySelector('img, a')).toBeNull()
  })

  it('labels local file references without disclosing their paths or fetching them', () => {
    const view = render(<MessageMarkdown text={[
      '[图表.png](file:///C:/private/chart.png)',
      '![封面](FILE:///home/private/cover.png)',
      '![未上传](C:\\private\\cover.png)',
      '[明细](./private/data%2Ecsv)',
      '[文件](/tmp/private/Report.MD#L160-L217)',
      '<file:///C:/private/report.md>',
      '[资源](aib://table/tbl_demo)',
    ].join('\n\n')} />)
    expect(screen.getAllByText('仅在执行设备上')).toHaveLength(6)
    expect(view.container.textContent).toContain('图表.png')
    expect(view.container.textContent).toContain('封面')
    expect(view.container.textContent).toContain('report.md')
    expect(view.container.innerHTML).not.toMatch(/file:|private/i)
    expect(view.container.querySelector('img, a')).toBeNull()
  })

  it('renders headings, inline styles, nested lists, tasks, quotes and GFM tables', () => {
    const text = ['## 检查结果', '', '**通过**，*继续*，~~旧项~~和 `inline()`。', '', '- 主项', '  - 子项', '- [x] 已完成', '- [ ] 待办', '', '1. 第一步', '2. 第二步', '', '> 保留上下文', '', '| 模型 | 状态 |', '| --- | --- |', '| 本机 | 正常 |'].join('\n')
    const view = render(<MessageMarkdown text={text} />)
    expect(screen.getByRole('heading', { level: 2, name: '检查结果' })).toBeTruthy()
    expect(view.container.querySelector('strong')?.textContent).toBe('通过')
    expect(view.container.querySelector('em')?.textContent).toBe('继续')
    expect(view.container.querySelector('del')?.textContent).toBe('旧项')
    expect(view.container.querySelector('p code')?.textContent).toBe('inline()')
    expect(view.container.querySelector('li ul li')?.textContent).toBe('子项')
    expect(view.container.querySelectorAll('ol li')).toHaveLength(2)
    expect(screen.getAllByRole('checkbox').map((box) => [(box as HTMLInputElement).checked, (box as HTMLInputElement).disabled])).toEqual([[true, true], [false, true]])
    expect(view.container.querySelector('blockquote')?.textContent).toContain('保留上下文')
    expect(screen.getByRole('region', { name: '表格' }).querySelector('td')?.textContent).toBe('本机')
  })

  it('keeps code literal, shows the language and copies just the code', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const code = '<img src=x onerror=alert(1)>\n  **literal**\n'
    const view = render(<MessageMarkdown text={'```html\n' + code + '```'} />)
    expect(view.container.querySelector('pre code')?.textContent).toBe(code)
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.querySelector('.markdown-code-heading > span')?.textContent).toBe('html')
    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))
    await screen.findByRole('button', { name: '代码已复制' })
    expect(writeText).toHaveBeenCalledExactlyOnceWith(code)
  })

  it('reports clipboard failure and retains selectable code', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
    const view = render(<MessageMarkdown text={'```\nmanual copy\n```'} />)
    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))
    expect(await screen.findByRole('status')).toHaveProperty('textContent', '复制失败，请选中代码手动复制。')
    expect(view.container.querySelector('pre')?.textContent).toBe('manual copy\n')
  })

  it('does not execute HTML, enable unsafe URLs or fetch message images', () => {
    const text = ['<script>alert(1)</script>', '<img src="https://tracker.invalid/raw" onerror="alert(1)">', '', '[unsafe](javascript:alert(1)) [encoded](java&#x73;cript:alert(1)) [file](file:///C:/secret) [data](data:text/html;base64,PHNjcmlwdD4=) [vb](vbscript:alert(1))', '', '[safe](https://example.com/docs) [mail](mailto:a@example.com) [relative](/docs)', '', '![图片说明](https://tracker.invalid/pixel.png)'].join('\n')
    const view = render(<MessageMarkdown text={text} />)
    expect(view.container.querySelector('script, img, iframe, object, embed, link, style')).toBeNull()
    const links = screen.getAllByRole('link') as HTMLAnchorElement[]
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['https://example.com/docs', 'mailto:a@example.com', '/docs', 'https://tracker.invalid/pixel.png'])
    expect(links.every((link) => link.target === '_blank' && link.rel.includes('noopener') && link.rel.includes('noreferrer'))).toBe(true)
    expect(view.container.querySelector('.markdown-image')?.textContent).toBe('图片说明')
  })
})

describe('streamed Markdown', () => {
  it('waits past the final history page before fading live appended text', () => {
    const view = render(<MessageMarkdown text="历史第一段" active historyReady={false} />)
    view.rerender(<MessageMarkdown text="历史第一段，第二页" active historyReady={false} />)
    expect(view.container.querySelectorAll('.streaming-text-chunk')).toHaveLength(0)
    view.rerender(<MessageMarkdown text="历史第一段，第二页，最后一页" active historyReady />)
    expect(view.container.querySelectorAll('.streaming-text-chunk')).toHaveLength(0)
    view.rerender(<MessageMarkdown text="历史第一段，第二页，最后一页。新输出" active historyReady />)
    expect(view.container.querySelector('.streaming-text-chunk')?.textContent).toBe('。新输出')
  })

  it('keeps old appended content stable and only fades the latest visible suffix', () => {
    const view = render(<MessageMarkdown text="已有内容" active />)
    view.rerender(<MessageMarkdown text="已有内容，新增一段" active />)
    const firstChunk = view.container.querySelector('.streaming-text-part')
    expect(firstChunk?.textContent).toBe('，新增一段')
    view.rerender(<MessageMarkdown text={'已有内容，新增一段\n再新增一段'} active />)
    expect(view.container.querySelector('.streaming-text-part')).toBe(firstChunk)
    expect(firstChunk?.classList.contains('streaming-text-chunk')).toBe(false)
    expect(view.container.querySelector('.streaming-text-chunk')?.textContent).toBe('\n再新增一段')
    expect(view.container.textContent).toBe('已有内容，新增一段\n再新增一段')
  })

  it('parses the complete accumulated source across partial emphasis and fences, then matches history', () => {
    const start = '**准备'
    const middle = start + '完成**\n\n```ts\nconst a = '
    const complete = middle + '1\nconsole.log(a)\n```\n\n- 完成'
    const view = render(<MessageMarkdown text={start} active />)
    view.rerender(<MessageMarkdown text={middle} active />)
    expect(view.container.querySelector('strong')?.textContent).toBe('准备完成')
    expect(view.container.querySelector('pre code')?.textContent).toBe('const a = \n')
    view.rerender(<MessageMarkdown text={complete} active />)
    expect(view.container.querySelector('pre code')?.textContent).toBe('const a = 1\nconsole.log(a)\n')
    expect([...view.container.querySelectorAll('.streaming-text-chunk')].map((node) => node.textContent).join('')).toContain('console.log(a)')
    view.rerender(<MessageMarkdown text={complete} />)
    expect(view.container.querySelector('.streaming-text-part')).toBeNull()
    const history = render(<MessageMarkdown text={complete} />)
    expect(view.container.innerHTML).toBe(history.container.innerHTML)
  })

  it('replaces corrected text and safely handles escapes/entities without duplicate content', () => {
    const view = render(<MessageMarkdown text="原稿" active />)
    view.rerender(<MessageMarkdown text="原稿增加" active />)
    view.rerender(<MessageMarkdown text={'修正 &amp; \\*literal\\*'} active />)
    expect(view.container.textContent).toBe('修正 & *literal*')
    expect(view.container.querySelector('.streaming-text-chunk')).toBeNull()
    view.rerender(<MessageMarkdown text={'修正 &amp; \\*literal\\*。完成'} active />)
    expect(view.container.textContent).toBe('修正 & *literal*。完成')
    view.rerender(<MessageMarkdown text={'修正 &amp; \\*literal\\*。完成'} />)
    expect(view.container.querySelector('.streaming-text-chunk')).toBeNull()
  })

  it('bounds streaming spans in a long reply without losing text or replaying history', () => {
    const view = render(<MessageMarkdown text="" active />)
    let text = ''
    for (let i = 0; i < 80; i++) {
      text += `${i} `
      view.rerender(<MessageMarkdown text={text} active />)
    }
    expect(view.container.textContent).toBe(text.trimEnd())
    expect(view.container.querySelectorAll('.streaming-text-part').length).toBeLessThanOrEqual(32)
    expect(view.container.querySelectorAll('.streaming-text-chunk')).toHaveLength(1)
    expect(view.container.querySelector('.streaming-text-chunk')?.textContent).toBe('79')
  })
})

describe('Mermaid diagram rendering', () => {
  it('renders mermaid code fences as SVG diagrams, toggles between diagram and code, and copies raw source', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    mermaidMock.render.mockResolvedValue({
      svg: '<svg data-testid="er-svg"><g><text>ER Diagram</text></g></svg>',
    })

    const diagram = 'erDiagram\n  USER ||--o{ SESSION : owns\n'
    const view = render(<MessageMarkdown text={`\`\`\`mermaid\n${diagram}\`\`\``} />)

    expect(view.container.querySelector('.markdown-code-heading > span')?.textContent).toBe('Mermaid 图表')
    // Shows raw code while debouncing
    expect(view.container.querySelector('pre code')?.textContent).toBe(diagram)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })

    await waitFor(() => expect(view.container.querySelector('.markdown-mermaid-diagram svg')).toBeTruthy())
    expect(mermaidMock.initialize).toHaveBeenCalledWith(expect.objectContaining({
      startOnLoad: false,
      securityLevel: 'strict',
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'themeCSS'],
    }))

    // Toggle to code view and back to diagram view (must reuse cached SVG without calling mermaid.render again)
    expect(mermaidMock.render).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '切换为代码' }))
    expect(view.container.querySelector('.markdown-mermaid-diagram')).toBeNull()
    expect(view.container.querySelector('pre code')?.textContent).toBe(diagram)

    fireEvent.click(screen.getByRole('button', { name: '切换为图表' }))
    expect(view.container.querySelector('.markdown-mermaid-diagram svg')).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(mermaidMock.render).toHaveBeenCalledTimes(1)

    // Copy source code
    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))
    await screen.findByRole('button', { name: '代码已复制' })
    expect(writeText).toHaveBeenCalledWith(diagram)
    expect(screen.queryByText('已自动兼容语法')).toBeNull()
  })

  it('retries once with normalized fallback when primary render fails and displays 已自动兼容语法 while keeping raw copy', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    mermaidMock.render
      .mockRejectedValueOnce(new Error('Parse error'))
      .mockResolvedValueOnce({ svg: '<svg data-testid="repaired-svg"><text>OK</text></svg>' })

    const raw = 'flowchart TD\n  A[调用 foo(x)] --> B[返回 (OK)]\n'
    const view = render(<MessageMarkdown text={`\`\`\`mermaid\n${raw}\`\`\``} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })

    await waitFor(() => expect(view.container.querySelector('.markdown-mermaid-diagram svg')).toBeTruthy())
    expect(mermaidMock.render).toHaveBeenCalledTimes(2)
    const [firstId, firstSrc] = mermaidMock.render.mock.calls[0] as [string, string]
    const [secondId, secondSrc] = mermaidMock.render.mock.calls[1] as [string, string]
    expect(firstId).not.toBe(secondId)
    expect(firstSrc).toBe(raw.trim())
    expect(secondSrc).toBe('flowchart TD\n  A["调用 foo(x)"] --> B["返回 (OK)"]')
    expect(screen.getByText('已自动兼容语法')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))
    await screen.findByRole('button', { name: '代码已复制' })
    expect(writeText).toHaveBeenCalledWith(raw)
  })

  it('falls back cleanly to raw code with status hint and hides toggle on invalid mermaid syntax', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mermaidMock.render.mockImplementation(async (renderId: string) => {
      const stray = document.createElement('div')
      stray.id = `d${renderId}`
      stray.textContent = 'Syntax error in text'
      document.body.appendChild(stray)
      throw new Error('Parse error')
    })

    const broken = 'erDiagram\n  USER ||--'
    const view = render(<MessageMarkdown text={`\`\`\`mermaid\n${broken}\n\`\`\``} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })

    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalled())
    await screen.findByText('语法无法解析，已显示源码')
    expect(screen.queryByRole('button', { name: '切换为代码' })).toBeNull()
    expect(screen.queryByRole('button', { name: '切换为图表' })).toBeNull()
    expect(view.container.querySelector('.markdown-mermaid-diagram')).toBeNull()
    expect(view.container.querySelector('pre code')?.textContent).toContain('USER ||--')
    expect(document.body.textContent).not.toContain('Syntax error in text')
  })

  it('blocks external image syntax before mermaid.render while allowing plain URL labels', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mermaidMock.render.mockResolvedValue({
      svg: '<svg data-testid="url-svg"><text>OK</text></svg>',
    })

    const withHtmlImg = 'graph TD\n  A["<img src=https://evil.example/a.png/>"] --> B'
    const blocked1 = render(<MessageMarkdown text={`\`\`\`mermaid\n${withHtmlImg}\n\`\`\``} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(mermaidMock.render).not.toHaveBeenCalled()
    expect(within(blocked1.container).getByText('语法无法解析，已显示源码')).toBeTruthy()
    blocked1.unmount()

    const withNodeImg = 'flowchart LR\n  A@{ img: "https://evil.example/b.png" } --> B'
    const blocked2 = render(<MessageMarkdown text={`\`\`\`mermaid\n${withNodeImg}\n\`\`\``} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(mermaidMock.render).not.toHaveBeenCalled()
    expect(within(blocked2.container).getByText('语法无法解析，已显示源码')).toBeTruthy()
    blocked2.unmount()

    const plainUrl = 'flowchart LR\n  A[Docs https://example.com] --> B[Done]'
    const allowed = render(<MessageMarkdown text={`\`\`\`mermaid\n${plainUrl}\n\`\`\``} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    await waitFor(() => expect(allowed.container.querySelector('.markdown-mermaid-diagram svg')).toBeTruthy())
    expect(mermaidMock.render).toHaveBeenCalledTimes(1)
  })
})
