import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { Composer } from './composer'
import { mergeCitations, type ReviewCitation } from './review-citation'
import { renderReviewSheet } from './review-image-sheet'
import { withReviewImages } from './review-message'

vi.mock('./review-image-sheet', () => ({ renderReviewSheet: vi.fn() }))

const original = { assetId: 'one', name: '预览.png', size: 1234, mediaType: 'image/png', previewable: true }
const region = { x: .019, y: .534, width: .198, height: .178 }
const note = { id: 'first', text: '好\n$example', author: '访客', resolved: false, createdAt: '2026-12-24T00:00:00Z', region }
const first: ReviewCitation = { file: original, number: 1, note }
const second: ReviewCitation = { ...first, number: 2, note: { ...note, id: 'other' } }
const mockSheet = vi.mocked(renderReviewSheet)

function setup() {
  const api = new PlatformApi('https://controller.example')
  const read = vi.spyOn(api, 'reviewContent').mockResolvedValue(new Blob(['original'], { type: 'image/png' }))
  const upload = vi.spyOn(api, 'uploadAsset').mockImplementation(async input => ({
    id: 'sheet-' + input.name, sessionId: input.sessionId, projectId: input.projectId,
    name: input.name, size: 5, mediaType: 'image/png', previewable: true, version: 1, createdAt: '', updatedAt: '',
  }))
  return { api, read, upload }
}

beforeEach(() => {
  mockSheet.mockReset().mockResolvedValue(new Blob(['sheet'], { type: 'image/png' }))
})

describe('annotation drafts', () => {
  it('keeps feedback out of the editable text and skill picker, even on a citation-only submission', () => {
    const submit = vi.fn().mockResolvedValue(false)
    const entries = mergeCitations([first], [first, second, second])
    expect(entries).toEqual([first, second])
    expect(mergeCitations(entries, [first])).toBe(entries)
    const change = vi.fn()
    render(<Composer value="" onChange={change} placeholder="输入" onSubmit={submit} canSend
      review={{ entries, onRemove: vi.fn() }} protocol="codex-app-server"
      tokens={[{ kind: 'skill', id: 'example', name: 'example', prefix: '$', insertText: '$example' }]} />)
    expect(screen.getByRole('textbox').textContent).toBe('')
    expect(submit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(submit).toHaveBeenCalledOnce()
    const sent = submit.mock.calls[0][0]
    expect(sent.text).toContain('左上角 1.9%, 53.4%，宽高 19.8% × 17.8%')
    expect(sent.text).toContain('标注 #2')
    expect(sent.text).toContain('> 好\n> $example')
    expect(sent.skillIds).toBeUndefined()
    expect(change).not.toHaveBeenCalled()
    expect(screen.getByRole('group', { name: '已引用的标注' })).toBeTruthy()
  })

  it('includes a private screenshot once alongside the numbered sheet after explicit send', async () => {
    const { api, upload } = setup()
    const entries = [first, second].map(entry => ({ ...entry, includeOriginal: true }))
    const attachments = Array.from({ length: 7 }, (_, i) => ({ assetId: 'other-' + i }))
    await expect(withReviewImages(api, 's', 'p', { text: '', attachments }, entries)).rejects.toThrow(/8/)
    expect(upload).not.toHaveBeenCalled()
    for (const files of [[], [original]]) {
      const sent = await withReviewImages(api, 's', 'p', { text: '原图', attachments: files }, entries)
      expect(sent.attachments?.map(item => item.assetId)).toEqual(['one', 'sheet-标注-1-预览.png'])
    }
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('uploads one numbered image per batch only to the original session and reuses it on retry', async () => {
    const { api, read, upload } = setup()
    const entries = [first, second]
    const input = { text: '调整', queueIfBusy: true, attachments: [{ assetId: 'manual' }] }
    const result = await withReviewImages(api, 's', 'p', input, entries)
    expect(read).toHaveBeenCalledExactlyOnceWith({ sessionId: 's', assetId: original.assetId })
    expect(mockSheet).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), entries)
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's', projectId: 'p', contentBase64: btoa('sheet') }))
    expect(result.attachments?.map(item => item.assetId)).toEqual(['manual', 'sheet-标注-1-预览.png'])
    expect(result.queueIfBusy).toBe(true)
    expect(await withReviewImages(api, 's', 'p', input, entries)).toEqual(result)
    expect(upload).toHaveBeenCalledOnce()
    expect(input.attachments).toHaveLength(1)
  })

  it('keeps distinct source images separate and splits large sets without renumbering', async () => {
    const { api, read } = setup()
    const entries = Array.from({ length: 9 }, (_, index) => ({ ...first, number: index + 1, note: { ...note, id: String(index) } }))
    const other = { ...first, file: { ...original, assetId: 'two' } }
    const result = await withReviewImages(api, 's', undefined, { text: '全部' }, [...entries, other])
    expect(read).toHaveBeenCalledTimes(2)
    expect(mockSheet.mock.calls.map(call => call[1].map(entry => entry.number))).toEqual([[1, 2, 3, 4, 5, 6, 7, 8], [9], [1]])
    expect(result.attachments).toHaveLength(3)
  })

  it('respects attachment limits before I/O and keeps unmarked images and text quotes separate', async () => {
    const { api, read, upload } = setup()
    const full = Array.from({ length: 8 }, (_, i) => ({ assetId: 'a' + i }))
    await expect(withReviewImages(api, 's', undefined, { text: '', attachments: full }, [first])).rejects.toThrow('超过 8 个')
    const unmarked = { ...first, note: { ...note, region: undefined } }
    const text = { ...unmarked, file: { ...original, assetId: 'doc', mediaType: 'text/plain', previewable: false } }
    const result = await withReviewImages(api, 's', undefined, { text: '', attachments: [original] }, [unmarked, text])
    expect(result.attachments).toEqual([original])
    expect(read).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('stops before upload after an identity change and refuses a cross-session upload result', async () => {
    const { api, upload } = setup()
    let identity = 'a'
    vi.spyOn(api, 'identityKey', 'get').mockImplementation(() => identity)
    mockSheet.mockImplementationOnce(async () => {
      identity = 'b'
      return new Blob(['data'], { type: 'image/png' })
    })
    await expect(withReviewImages(api, 's', 'p', { text: '' }, [first])).rejects.toThrow('账号已更换')
    expect(upload).not.toHaveBeenCalled()
    upload.mockResolvedValueOnce({ ...original, id: 'id', sessionId: 'other', projectId: 'p', createdAt: '', updatedAt: '', version: 1 })
    await expect(withReviewImages(api, 's', 'p', { text: '' }, [first])).rejects.toThrow('不匹配')
  })
})
