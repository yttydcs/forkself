import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { ConfigurationContentEditor } from './configuration-content-editor'
import type { ConfigurationContentEditorProps } from './configuration-content-editor'

const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
beforeEach(() => {
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(0, 0, 0, 16) })
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks()
  if (rangeRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect)
  else delete (Range.prototype as Partial<Range>).getBoundingClientRect
  if (rangeRects) Object.defineProperty(Range.prototype, 'getClientRects', rangeRects)
  else delete (Range.prototype as Partial<Range>).getClientRects
})

async function editor() {
  const textbox = await screen.findByRole('textbox', { name: '配置内容' }, { timeout: 10000 })
  const view = EditorView.findFromDOM(textbox)
  expect(view).not.toBeNull()
  return { textbox, view: view! }
}

function Controlled({ initial = '', onChange = () => {}, ...props }: Omit<ConfigurationContentEditorProps, 'value' | 'onChange'> & { initial?: string; onChange?: (value: string) => void }) {
  const [value, setValue] = useState(initial)
  return <ConfigurationContentEditor {...props} value={value} onChange={next => { setValue(next); onChange(next) }} />
}

describe('real configuration CodeMirror editor', () => {
  it('formats valid JSON losslessly as one undoable operation', async () => {
    const source = '{"id":9007199254740993,"items":[1,2]}'
    render(<Controlled kind="json" initial={source} />)
    const { view } = await editor()
    fireEvent.click(screen.getByRole('button', { name: '格式化 JSON' }))
    expect(view.state.doc.toString()).toContain('"id": 9007199254740993')
    expect(view.state.doc.toString()).toContain('\n')
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(view.state.doc.toString()).toBe(source)
    fireEvent.click(screen.getByRole('button', { name: '重做' }))
    expect(view.state.doc.toString()).toContain('"id": 9007199254740993')
  }, 20000)

  it('does not overwrite malformed JSON and locates the error on its actual line', async () => {
    const source = '{"name":\n}', onChange = vi.fn()
    render(<Controlled kind="json" initial={source} onChange={onChange} />)
    const { view, textbox } = await editor()
    fireEvent.click(screen.getByRole('button', { name: '格式化 JSON' }))
    expect(screen.getByRole('alert').textContent).toContain('JSON 格式无效，未更改内容')
    expect(view.state.doc.toString()).toBe(source)
    expect(onChange).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('status', { name: 'JSON检查' }).textContent).toContain('第2行，第1列：JSON 格式无效'))
    fireEvent.click(screen.getByRole('button', { name: '定位JSON错误' }))
    expect(view.state.selection.main.head).toBe(source.indexOf('}'))
    expect(document.activeElement).toBe(textbox)
  })

  it('reports formatting limits without replacing a valid but excessively deep source', async () => {
    const source = '['.repeat(300) + '0' + ']'.repeat(300), onChange = vi.fn()
    render(<Controlled kind="json" initial={source} onChange={onChange} />)
    const { view } = await editor()
    fireEvent.click(screen.getByRole('button', { name: '格式化 JSON' }))
    expect(screen.getByRole('alert').textContent).toContain('256')
    expect(view.state.doc.toString()).toBe(source)
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each([
    ['加粗', '**加粗文字**'], ['标题', '## '], ['列表', '- '], ['插入链接', '[链接文字](https://example.com)'], ['代码块', '```\n代码\n```'],
  ])('applies the Markdown %s tool in a single undoable transaction', async (label, expected) => {
    render(<Controlled kind="skill" />)
    const { view } = await editor()
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(view.state.doc.toString()).toBe(expected)
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(view.state.doc.toString()).toBe('')
  })

  it('keeps the editor and its undo history while switching to a safe Markdown preview', async () => {
    const source = '# Hello\n\n[Docs](https://docs.example/)\n\n[Unsafe](javascript:alert(1))\n\n![Tracker](https://tracker.example/pixel)\n\n<img src="https://tracker.example/raw"><script>window.bad=true</script>'
    render(<Controlled kind="skill" initial={source} />)
    const { view, textbox } = await editor()
    act(() => view.dispatch({ selection: { anchor: 2, head: 7 } }))
    fireEvent.click(screen.getByRole('button', { name: '加粗' }))
    fireEvent.click(screen.getByRole('tab', { name: '预览' }))
    const preview = screen.getByRole('tabpanel', { name: 'Markdown预览' })
    expect(within(preview).getByRole('heading', { name: 'Hello' }).querySelector('strong')).not.toBeNull()
    expect(preview.querySelector('script, img, iframe, a[href^="javascript:"], a[href^="data:"]')).toBeNull()
    const link = within(preview).getByRole('link', { name: 'Docs' })
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(within(preview).getByRole('link', { name: '图片：Tracker' }).getAttribute('href')).toBe('https://tracker.example/pixel')
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    expect(EditorView.findFromDOM(textbox)).toBe(view)
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(view.state.doc.toString()).toBe(source)
  })

  it('preserves history and selection across controlled echoes, then clears history when changing resources', async () => {
    const onChange = vi.fn()
    const rendered = render(<ConfigurationContentEditor kind="text" value="first" onChange={onChange} resourceKey="a" />)
    const { view, textbox } = await editor()
    act(() => view.dispatch({ changes: { from: 5, insert: '!' }, selection: { anchor: 3 }, userEvent: 'input' }))
    rendered.rerender(<ConfigurationContentEditor kind="text" value="first!" onChange={onChange} resourceKey="a" />)
    expect(EditorView.findFromDOM(textbox)).toBe(view)
    expect(view.state.selection.main.head).toBe(3)
    expect(screen.getByRole('button', { name: '撤销' }).hasAttribute('disabled')).toBe(false)
    const count = onChange.mock.calls.length
    rendered.rerender(<ConfigurationContentEditor kind="text" value="second resource" onChange={onChange} resourceKey="b" />)
    expect(view.state.doc.toString()).toBe('second resource')
    expect(onChange).toHaveBeenCalledTimes(count)
    expect(screen.getByRole('button', { name: '撤销' }).hasAttribute('disabled')).toBe(true)
    act(() => { expect(undo(view)).toBe(false) })
    expect(view.state.doc.toString()).toBe('second resource')
  })

  it('updates controlled text without reporting it as a new edit and honors read-only in both CM and the DOM', async () => {
    const onChange = vi.fn()
    const rendered = render(<ConfigurationContentEditor kind="skill" value="original" onChange={onChange} />)
    const { view, textbox } = await editor()
    rendered.rerender(<ConfigurationContentEditor kind="skill" value="replacement" onChange={onChange} disabled />)
    expect(view.state.doc.toString()).toBe('replacement')
    expect(view.state.readOnly).toBe(true)
    expect(textbox.getAttribute('contenteditable')).toBe('false')
    expect(textbox.getAttribute('aria-readonly')).toBe('true')
    expect(onChange).not.toHaveBeenCalled()
    expect(within(screen.getByRole('toolbar', { name: '内容编辑工具' })).getAllByRole('button').every(button => button.hasAttribute('disabled'))).toBe(true)
    rendered.rerender(<ConfigurationContentEditor kind="skill" value="replacement" onChange={onChange} />)
    expect(EditorView.findFromDOM(textbox)).toBe(view)
    expect(view.state.readOnly).toBe(false)
    expect(textbox.getAttribute('contenteditable')).toBe('true')
  })

  it('intercepts Ctrl-S with the latest callback, blocks it while disabled and leaves native Tab unbound', async () => {
    const first = vi.fn(), latest = vi.fn()
    const rendered = render(<ConfigurationContentEditor kind="text" value="text" onChange={vi.fn()} onSave={first} />)
    const { textbox } = await editor()
    rendered.rerender(<ConfigurationContentEditor kind="text" value="text" onChange={vi.fn()} onSave={latest} />)
    const save = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true })
    act(() => { textbox.dispatchEvent(save) })
    expect(save.defaultPrevented).toBe(true)
    expect(latest).toHaveBeenCalledOnce()
    expect(first).not.toHaveBeenCalled()
    const tab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true })
    act(() => { textbox.dispatchEvent(tab) })
    expect(tab.defaultPrevented).toBe(false)
    rendered.rerender(<ConfigurationContentEditor kind="text" value="text" onChange={vi.fn()} onSave={latest} disabled />)
    fireEvent.keyDown(textbox, { key: 's', code: 'KeyS', ctrlKey: true })
    expect(latest).toHaveBeenCalledOnce()
  })

  it('reconfigures language without replacing the editor instance', async () => {
    const rendered = render(<ConfigurationContentEditor kind="text" value="{}" onChange={vi.fn()} />)
    const { view, textbox } = await editor()
    rendered.rerender(<ConfigurationContentEditor kind="json" value="{}" onChange={vi.fn()} />)
    expect(EditorView.findFromDOM(textbox)).toBe(view)
    await waitFor(() => expect(screen.getByRole('button', { name: '格式化 JSON' })).not.toBeNull())
  })

  it('enables Markdown editing and preview for instructions, command, and .md files', async () => {
    const rendered = render(<ConfigurationContentEditor kind="text" category="instructions" value="# Rules" onChange={vi.fn()} />)
    await editor()
    expect(screen.getByRole('tab', { name: '预览' })).toBeTruthy()
    rendered.rerender(<ConfigurationContentEditor kind="text" category="command" value="## Cmd" onChange={vi.fn()} />)
    expect(screen.getByRole('tab', { name: '预览' })).toBeTruthy()
    rendered.rerender(<ConfigurationContentEditor kind="text" category="general" filename="notes.md" value="# Notes" onChange={vi.fn()} />)
    expect(screen.getByRole('tab', { name: '预览' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '预览' }))
    expect(within(screen.getByRole('tabpanel', { name: 'Markdown预览' })).getByRole('heading', { name: 'Notes' })).toBeTruthy()
  })

  it('defaults read-only Markdown to safe preview and hides redundant editing tools', async () => {
    const rendered = render(<ConfigurationContentEditor kind="skill" value="# Read only" onChange={vi.fn()} readOnly />)
    const previewTab = await screen.findByRole('tab', { name: '预览' })
    expect(previewTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('button', { name: '加粗' })).toBeNull()
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    expect(within(screen.getByRole('tabpanel', { name: 'Markdown预览' })).getByRole('heading', { name: 'Read only' })).toBeTruthy()

    rendered.rerender(<ConfigurationContentEditor kind="text" value="plain text" onChange={vi.fn()} readOnly />)
    expect(screen.queryByRole('toolbar', { name: '内容编辑工具' })).toBeNull()

    rendered.rerender(<ConfigurationContentEditor kind="json" value='{"a":1}' onChange={vi.fn()} readOnly />)
    expect(screen.queryByRole('button', { name: '格式化 JSON' })).toBeNull()
    expect(screen.getByRole('button', { name: '折叠全部' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '展开全部' })).toBeTruthy()
  })

  it('skips error diagnostics on empty JSON and formats platform-specific shortcut hints', async () => {
    const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    render(<Controlled kind="json" initial="" />)
    await editor()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(screen.getByRole('status', { name: 'JSON检查' }).textContent).toBe('JSON 语法检查')
    const undoBtn = screen.getByRole('button', { name: '撤销' })
    expect(undoBtn.getAttribute('title')).toBeNull()
    expect(undoBtn.getAttribute('data-tooltip')).toContain('⌘Z')
    platformSpy.mockRestore()
  })
})
