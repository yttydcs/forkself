import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ComposerReviewChips } from './composer-review-chips'
import type { ReviewCitation } from './review-citation'

const first: ReviewCitation = {
  file: { assetId: 'asset_a', name: '原型.png' },
  note: { id: 'note_a', author: '访客', text: '这里保留空白', createdAt: '2026-12-24T01:00:00Z', resolved: false },
  number: 1,
}
const second: ReviewCitation = {
  file: { assetId: 'asset_b', name: '$review @原型.md' },
  note: { ...first.note, id: 'note_b', text: '把这一段移到前面', quote: '目标与范围' },
  number: 1,
}
const third: ReviewCitation = {
  ...first,
  note: { ...first.note, id: 'note_c', text: '缩小标题' },
  number: 2,
}

describe('composer review chips', () => {
  it('keeps references independent from form input and opens the correct file when numbers repeat', () => {
    const submit = vi.fn()
    const open = vi.fn()
    const remove = vi.fn()
    render(<form onSubmit={event => { event.preventDefault(); submit() }}>
      <ComposerReviewChips entries={[first, second, third]} disabled={false} onOpen={open} onRemove={remove} />
      <textarea defaultValue="继续修改" />
    </form>)
    const group = within(screen.getByRole('group', { name: '已引用的标注' }))
    expect(group.queryByText(second.note.text)).toBeNull()
    fireEvent.click(group.getByRole('button', { name: '查看标注 #1，$review @原型.md' }))
    const detail = within(screen.getByRole('dialog', { name: '标注 #1，$review @原型.md' }))
    expect(detail.getByText('$review @原型.md')).toBeTruthy()
    expect(detail.getByText('访客')).toBeTruthy()
    expect(detail.getByText('目标与范围')).toBeTruthy()
    expect(detail.getByText(second.note.text)).toBeTruthy()
    fireEvent.click(detail.getByRole('button', { name: '打开原文件' }))
    expect(open).toHaveBeenCalledWith(second.file)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(group.getByRole('button', { name: '移除标注 #2，原型.png' }))
    expect(remove).toHaveBeenCalledExactlyOnceWith(third)
    expect(submit).not.toHaveBeenCalled()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('继续修改')
  })

  it('supports dismissal without changing the draft and hides unavailable actions', () => {
    const remove = vi.fn()
    const { rerender } = render(<ComposerReviewChips entries={[first]} disabled={false} onRemove={remove} />)
    fireEvent.click(screen.getByRole('button', { name: '查看标注 #1，原型.png' }))
    expect(screen.queryByRole('button', { name: '打开原文件' })).toBeNull()
    expect(screen.queryByRole('blockquote')).toBeNull()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(<ComposerReviewChips entries={[first]} disabled onRemove={remove} />)
    fireEvent.click(screen.getByRole('button', { name: '移除标注 #1，原型.png' }))
    expect(remove).not.toHaveBeenCalled()
    rerender(<ComposerReviewChips entries={[]} disabled={false} onRemove={remove} />)
    expect(screen.queryByRole('group')).toBeNull()
  })
})
