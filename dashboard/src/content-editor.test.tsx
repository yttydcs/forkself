import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { foldedRanges } from '@codemirror/language'
import { ContentEditor } from './content-editor'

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
  const textbox = await screen.findByRole('textbox', { name: '记忆正文' }, { timeout: 10000 })
  const view = EditorView.findFromDOM(textbox)
  expect(view).not.toBeNull()
  return { textbox, view: view! }
}

function key(target: HTMLElement, value: string, code: string) {
  const event = new KeyboardEvent('keydown', { key: value, code, ctrlKey: true, bubbles: true, cancelable: true })
  act(() => { target.dispatchEvent(event) })
  return event
}

describe('shared content editor read-only behavior', () => {
  it('allows focus, selection and safe Markdown preview while blocking edits and save', async () => {
    const source = '# Read only\n\n[Docs](https://docs.example/)\n\n![Image](https://tracker.example/pixel)'
    const onChange = vi.fn(), onSave = vi.fn()
    render(<ContentEditor format="markdown" value={source} onChange={onChange} onSave={onSave} readOnly aria-label="记忆正文" />)
    const preview = await screen.findByRole('tabpanel', { name: 'Markdown预览' }, { timeout: 10000 })
    expect(within(preview).getByRole('heading', { name: 'Read only' })).not.toBeNull()
    expect(preview.querySelector('img')).toBeNull()
    expect(within(preview).getByRole('link', { name: '图片：Image' })).not.toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    const { view, textbox } = await editor()
    expect(view.state.readOnly).toBe(true)
    expect(textbox.getAttribute('contenteditable')).toBe('false')
    expect(textbox.getAttribute('aria-readonly')).toBe('true')
    expect(textbox.tabIndex).toBe(0)
    act(() => { view.focus(); view.dispatch({ selection: { anchor: 2, head: 11 } }) })
    expect(document.activeElement).toBe(textbox)
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('Read only')
    for (const label of ['撤销', '重做', '加粗', '标题', '列表', '插入链接', '代码块', '减少缩进', '增加缩进']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull()
    }
    expect(key(textbox, 's', 'KeyS').defaultPrevented).toBe(true)
    fireEvent.click(screen.getByRole('tab', { name: '预览' }))
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    expect(EditorView.findFromDOM(textbox)).toBe(view)
    expect(view.state.doc.toString()).toBe(source)
    expect(onChange).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
  }, 20000)

  it('blocks undo and indentation after permission changes without losing the existing history', async () => {
    const onChange = vi.fn(), onSave = vi.fn()
    const rendered = render(<ContentEditor format="markdown" value="draft" onChange={onChange} onSave={onSave} aria-label="记忆正文" />)
    const { textbox, view } = await editor()
    act(() => view.dispatch({ changes: { from: 5, insert: '!' }, userEvent: 'input' }))
    rendered.rerender(<ContentEditor format="markdown" value="draft!" onChange={onChange} onSave={onSave} readOnly aria-label="记忆正文" />)
    const edits = onChange.mock.calls.length
    key(textbox, 'z', 'KeyZ')
    key(textbox, ']', 'BracketRight')
    key(textbox, 's', 'KeyS')
    expect(view.state.doc.toString()).toBe('draft!')
    expect(onChange).toHaveBeenCalledTimes(edits)
    expect(onSave).not.toHaveBeenCalled()
    rendered.rerender(<ContentEditor format="markdown" value="draft!" onChange={onChange} onSave={onSave} aria-label="记忆正文" />)
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    expect(EditorView.findFromDOM(textbox)).toBe(view)
    expect(textbox.getAttribute('contenteditable')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(view.state.doc.toString()).toBe('draft')
  })

  it('keeps read-only preview available after busy state and resets history on a different resource', async () => {
    const onChange = vi.fn()
    const rendered = render(<ContentEditor format="markdown" value="first" onChange={onChange} resourceKey="first" aria-label="记忆正文" />)
    const { textbox, view } = await editor()
    act(() => view.dispatch({ changes: { from: 5, insert: '!' }, userEvent: 'input' }))
    rendered.rerender(<ContentEditor format="markdown" value="first!" onChange={onChange} resourceKey="first" readOnly disabled aria-label="记忆正文" />)
    expect(screen.getByRole('tab', { name: '预览' }).hasAttribute('disabled')).toBe(true)
    expect(textbox.hasAttribute('tabindex')).toBe(false)
    rendered.rerender(<ContentEditor format="markdown" value="first!" onChange={onChange} resourceKey="first" readOnly aria-label="记忆正文" />)
    expect(screen.getByRole('tab', { name: '预览' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel', { name: 'Markdown预览' }).textContent).toBe('first!')
    const edits = onChange.mock.calls.length
    rendered.rerender(<ContentEditor format="markdown" value="# Second" onChange={onChange} resourceKey="second" readOnly aria-label="记忆正文" />)
    expect(screen.getByRole('tab', { name: '预览' }).getAttribute('aria-selected')).toBe('true')
    expect(view.state.doc.toString()).toBe('# Second')
    rendered.rerender(<ContentEditor format="markdown" value="# Second" onChange={onChange} resourceKey="second" aria-label="记忆正文" />)
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    expect(screen.getByRole('button', { name: '撤销' }).hasAttribute('disabled')).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(edits)
  })

  it('permits JSON folding and error navigation in read-only mode without editing the document', async () => {
    const onChange = vi.fn(), source = '{\n  "name": "value"\n}'
    const rendered = render(<ContentEditor format="json" value={source} onChange={onChange} readOnly aria-label="记忆正文" />)
    const { textbox, view } = await editor()
    expect(screen.queryByRole('button', { name: '格式化 JSON' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '折叠全部' }))
    expect(foldedRanges(view.state).size).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: '展开全部' }))
    expect(foldedRanges(view.state).size).toBe(0)
    const invalid = '{"name":\n}'
    rendered.rerender(<ContentEditor format="json" value={invalid} onChange={onChange} readOnly aria-label="记忆正文" />)
    const locate = await screen.findByRole('button', { name: '定位JSON错误' })
    fireEvent.click(locate)
    await waitFor(() => expect(view.state.selection.main.head).toBe(invalid.indexOf('}')))
    expect(document.activeElement).toBe(textbox)
    expect(view.state.doc.toString()).toBe(invalid)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('forwards disabled semantics independently from readOnly and restores interactivity when cleared', async () => {
    const onChange = vi.fn(), onSave = vi.fn()
    const rendered = render(<ContentEditor format="markdown" value="locked" onChange={onChange} onSave={onSave} disabled aria-label="记忆正文" />)
    const { textbox, view } = await editor()
    const wrapper = textbox.closest('.configuration-content-editor')
    expect(wrapper?.getAttribute('data-disabled')).toBe('true')
    expect(wrapper?.getAttribute('data-readonly')).toBeNull()
    expect(view.state.readOnly).toBe(true)
    expect(textbox.getAttribute('contenteditable')).toBe('false')
    expect(textbox.getAttribute('aria-readonly')).toBe('true')
    expect(textbox.hasAttribute('tabindex')).toBe(false)
    expect(screen.getByRole('tab', { name: '预览' }).hasAttribute('disabled')).toBe(true)
    expect(key(textbox, 's', 'KeyS').defaultPrevented).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()

    rendered.rerender(<ContentEditor format="markdown" value="locked" onChange={onChange} onSave={onSave} readOnly aria-label="记忆正文" />)
    expect(wrapper?.getAttribute('data-disabled')).toBeNull()
    expect(wrapper?.getAttribute('data-readonly')).toBe('true')
    expect(textbox.tabIndex).toBe(0)
    expect(screen.getByRole('tab', { name: '预览' }).hasAttribute('disabled')).toBe(false)

    rendered.rerender(<ContentEditor format="markdown" value="locked" onChange={onChange} onSave={onSave} aria-label="记忆正文" />)
    expect(wrapper?.getAttribute('data-disabled')).toBeNull()
    expect(wrapper?.getAttribute('data-readonly')).toBeNull()
    expect(textbox.getAttribute('contenteditable')).toBe('true')
    expect(textbox.getAttribute('aria-readonly')).toBe('false')
    key(textbox, 's', 'KeyS')
    expect(onSave).toHaveBeenCalledTimes(1)
  })
})
