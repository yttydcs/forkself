import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { ReviewableAttachment, SharedReviewPage } from './attachment-review'
import { SessionAttachmentPane } from './shell/SessionAttachmentPane'
import { App } from './app'

const file = { name: '界面.png', assetId: 'asset_1', mediaType: 'image/png', size: 100, previewable: true }
const html = { ...file, name: '原型.html', mediaType: 'text/plain', previewable: false }
const target = { sessionId: 'ses_1', assetId: file.assetId }
const note = {
  id: 'note_1', author: '访客 · 小李', text: '这里请标明单位', createdAt: '2026-12-20T00:00:00Z', resolved: false,
  region: { x: .2, y: .3, width: .15, height: .05 },
}
const token = 'arvtok_' + 'a'.repeat(32)
function setup() {
  const api = new PlatformApi()
  const get = vi.spyOn(api, 'getAttachmentReview').mockResolvedValue({ file, notes: [note], invites: [], permission: 'view' })
  const content = vi.spyOn(api, 'reviewContent').mockResolvedValue(new Blob(['test'], { type: 'image/png' }))
  const draft = vi.fn()
  vi.stubGlobal('fetch', vi.fn())
  return { api, get, content, draft }
}
function mockBlobUrl() {
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:review-test'
    static revokeObjectURL = revoke
  })
  return revoke
}
function button(name: string) { return screen.getByRole('button', { name }) }
function mockDialog() {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
}
async function editWholeFile() {
  fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }))
  fireEvent.click(button('标注整份文件'))
  return screen.getByLabelText('标注内容') as HTMLTextAreaElement
}
function selectText(element: HTMLElement) {
  const range = document.createRange()
  Object.defineProperty(range, 'getBoundingClientRect', { value: () => new DOMRect() })
  range.selectNodeContents(element)
  window.getSelection()?.removeAllRanges()
  window.getSelection()?.addRange(range)
  fireEvent(document, new Event('selectionchange'))
}

afterEach(() => {
  window.getSelection()?.removeAllRanges()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('preview annotations', () => {
  it('does not offer a share link that depends on a private renderer', async () => {
    const { api, get } = setup()
    const custom = { ...file, name: 'demo.palette', mediaType: 'application/octet-stream', previewable: false }
    get.mockResolvedValue({ file: custom, notes: [], invites: [], permission: 'view' })
    render(<ReviewableAttachment api={api} target={target} attachment={custom} resolveUrl={() => '/owner'} />)
    await screen.findByRole('button', { name: /标注列表/ })
    expect(screen.queryByRole('button', { name: '分享预览' })).toBeNull()
    expect(screen.getByRole('link', { name: '下载文件' })).toBeTruthy()
  })

  it('keeps marking and the list in the header and preserves a suspended draft', async () => {
    const { api } = setup()
    mockDialog()
    const view = render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} />)
    const share = button('分享预览')
    expect(share.closest('.conversation-heading .conversation-actions')).toBeTruthy()
    expect(share.classList.contains('conversation-share-btn')).toBe(true)
    const download = screen.getByRole('link', { name: '下载原图' })
    expect(download.closest('.conversation-heading')).toBe(share.closest('.conversation-heading'))
    expect(download.getAttribute('download')).toBe(file.name)
    expect(download.getAttribute('href')).toBe('/owner')
    const mark = await screen.findByRole('button', { name: '开启标注模式' })
    expect(mark.closest('.conversation-heading')).toBe(share.closest('.conversation-heading'))
    expect(button('标注列表（1 条未解决）').closest('.conversation-heading')).toBe(mark.closest('.conversation-heading'))
    expect(screen.queryByLabelText('标注内容')).toBeNull()
    expect(view.container.querySelector('.review-dock')).toBeNull()
    const input = await editWholeFile()
    fireEvent.change(input, { target: { value: '尚未发送' } })
    const navigator = view.container.querySelector('.image-viewer .preview-navigator')
    for (const name of ['缩小', '放大', '原始大小', '重置视图']) {
      expect(navigator?.contains(button(name))).toBe(true)
      expect(button(name).closest('.review-dock')).toBeNull()
    }
    expect(view.container.querySelector('.attachment-preview-actions')).toBeNull()
    expect(button('分享预览')).toBe(share)
    fireEvent.click(share)
    await screen.findByRole('button', { name: '创建只读链接' })
    fireEvent.click(button('关闭窗口'))
    expect((input as HTMLTextAreaElement).value).toBe('尚未发送')
    fireEvent.click(button('标注列表（1 条未解决）'))
    expect(screen.queryByLabelText('标注内容')).toBeNull()
    fireEvent.click(button('继续编辑草稿'))
    expect(button('缩小').closest('.attachment-preview-stage')).toBeTruthy()
    expect((screen.getByLabelText('标注内容') as HTMLTextAreaElement).value).toBe('尚未发送')
    fireEvent.click(button('取消标注'))
    fireEvent.click(button('标注列表（1 条未解决）'))
    expect(screen.queryByText('继续编辑草稿')).toBeNull()
  })

  it('places annotations with C only in the preview and lets Escape cancel placement', async () => {
    const { api } = setup()
    const view = render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} />)
    const stage = view.container.querySelector('.attachment-preview-stage')!
    await screen.findByRole('button', { name: '开启标注模式' })
    fireEvent.keyDown(stage, { key: 'c', ctrlKey: true })
    expect(button('开启标注模式').getAttribute('aria-pressed')).toBe('false')
    fireEvent.keyDown(stage, { key: 'c' })
    await screen.findByRole('button', { name: '退出标注模式' })
    fireEvent.keyDown(stage, { key: 'Escape' })
    fireEvent.keyDown(await editWholeFile(), { key: 'c' })
    expect(button('开启标注模式').getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps continuous marking local to a split and active after save, cancel, reading and closing the list', async () => {
    const { api, get } = setup()
    let measure!: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(update: () => void) { measure = update }
      observe() {}
      disconnect() {}
    })
    const add = vi.spyOn(api, 'addReviewNote').mockResolvedValue(note)
    get.mockResolvedValueOnce({ file, notes: [], invites: [] }).mockResolvedValueOnce({ file, notes: [], invites: [] })
    render(<>
      <ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/left'} />
      <ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/right'} />
    </>)
    const [left, right] = await screen.findAllByRole('button', { name: '开启标注模式' })
    fireEvent.click(right)
    expect(left.getAttribute('aria-pressed')).toBe('false')
    expect(right.getAttribute('aria-pressed')).toBe('true')
    const viewport = screen.getAllByRole('button', { name: '查看原始大小' })[1]
    const img = screen.getAllByAltText(file.name)[1]
    Object.defineProperties(viewport, {
      clientWidth: { value: 600 }, clientHeight: { value: 400 }, setPointerCapture: { value: vi.fn() },
    })
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 400))
    act(measure)
    Object.defineProperties(img, { naturalWidth: { value: 600 }, naturalHeight: { value: 400 } })
    fireEvent.load(img)
    expect(button('在图片上标注')).toBe(viewport)
    fireEvent.pointerDown(viewport, { button: 0, pointerId: 1, clientX: 120, clientY: 80 })
    fireEvent.pointerUp(viewport, { button: 0, pointerId: 1, clientX: 240, clientY: 180 })
    const input = screen.getByLabelText('标注内容')
    expect(input).toBe(document.activeElement)
    fireEvent.change(input, { target: { value: note.text } })
    fireEvent.click(button('添加标注'))
    expect(add).toHaveBeenCalledExactlyOnceWith(target, {
      text: note.text, region: { x: .2, y: .2, width: .2, height: .25 },
    })
    await screen.findByText('已添加标注')
    await waitFor(() => expect(screen.getAllByRole('button', { name: '标注列表（1 条未解决）' })).toHaveLength(2))
    expect(screen.queryByLabelText('标注内容')).toBeNull()
    expect(right.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(viewport)
    fireEvent.click(button('取消标注'))
    expect(right.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getAllByRole('button', { name: /标注列表/ })[1])
    fireEvent.click(screen.getByText(note.text))
    expect(right.getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(right, { key: 'Escape' })
    expect(screen.queryByText(note.text)).toBeNull()
    expect(right.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(right)
    expect(right.getAttribute('aria-pressed')).toBe('false')
  })

  it('does not submit during IME selection or a line break and saves a whole-file note', async () => {
    const { api, get } = setup()
    const add = vi.spyOn(api, 'addReviewNote').mockResolvedValue(note)
    const prior = { ...note, id: 'prior', text: '上一条' }
    get.mockResolvedValue({ file, notes: [prior, note], invites: [] })
      .mockResolvedValueOnce({ file, notes: [prior], invites: [] })
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} />)
    const input = await editWholeFile()
    fireEvent.change(input, { target: { value: note.text } })
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(add).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(add).toHaveBeenCalledExactlyOnceWith(target, { text: note.text })
    expect(await screen.findByText('已添加标注')).toBeTruthy()
    expect(screen.queryByText(prior.text)).toBeNull()
    fireEvent.click(button('标注列表（2 条未解决）'))
    expect(screen.getByText(prior.text)).toBeTruthy()
    fireEvent.keyDown(button('收起标注列表'), { key: 'Escape' })
    expect(screen.queryByText(note.text)).toBeNull()
  })

  it('loads the list immediately but references only an explicitly selected note', async () => {
    const { api, get, draft } = setup()
    const create = vi.spyOn(api, 'createReviewInvite')
    const resolved = { ...note, resolved: true }
    const resolve = vi.spyOn(api, 'resolveReviewNote').mockResolvedValue(resolved)
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} onDraft={draft} />)
    expect(get).toHaveBeenCalledOnce()
    const listToggle = await screen.findByRole('button', { name: /标注列表/ })
    expect(screen.queryByText(note.text)).toBeNull()
    fireEvent.click(listToggle)
    expect(screen.getByText(note.text)).toBeTruthy()
    expect(draft).not.toHaveBeenCalled()
    fireEvent.click(button('引用到会话'))
    expect(draft).toHaveBeenCalledExactlyOnceWith([{ file, note, number: 1 }])
    get.mockResolvedValue({ file, notes: [resolved], invites: [] })
    fireEvent.click(button('解决'))
    await screen.findByText('没有未解决的标注')
    expect(button('标注列表').querySelector('.review-bar-count')).toBeNull()
    fireEvent.click(button('已解决'))
    await screen.findByText('重开')
    expect(screen.queryByRole('button', { name: '引用未解决标注' })).toBeNull()
    expect(resolve).toHaveBeenCalledWith(target, note.id, true)
    resolve.mockResolvedValue(note)
    get.mockResolvedValue({ file, notes: [note], invites: [] })
    fireEvent.click(button('重开'))
    expect(resolve).toHaveBeenCalledWith(target, note.id, false)
    await screen.findByText('还没有已解决的标注')
    fireEvent.click(button('未解决'))
    expect(screen.getByText(note.text)).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('edits only an explicitly editable body, preserving its location and respecting IME composition', async () => {
    mockDialog()
    const { api, get, draft } = setup()
    const mine = { ...note, id: 'owner-note', author: '所有者', text: '原意见', canEdit: true }
    const edited = { ...mine, text: '标上单位\n保留小数点' }
    const edit = vi.spyOn(api, 'editReviewNote').mockResolvedValue(edited)
    const change = vi.fn()
    get.mockResolvedValueOnce({ file, notes: [note, mine], invites: [] })
      .mockResolvedValue({ file, notes: [note, edited], invites: [] })
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'}
      onDraft={draft} onNotesChange={change} />)
    fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }))
    expect(screen.getAllByRole('button', { name: '删除标注' })).toHaveLength(2)
    fireEvent.click(button('编辑标注'))
    const input = screen.getByLabelText('标注内容') as HTMLTextAreaElement
    expect(input.value).toBe(mine.text)
    expect(document.activeElement).toBe(input)
    expect(button('保存修改').hasAttribute('disabled')).toBe(true)
    fireEvent.change(input, { target: { value: '  ' } })
    expect(button('保存修改').hasAttribute('disabled')).toBe(true)
    fireEvent.change(input, { target: { value: '📌'.repeat(2001) } })
    expect(button('保存修改').hasAttribute('disabled')).toBe(true)
    fireEvent.change(input, { target: { value: ' ' + edited.text + ' ' } })
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(edit).not.toHaveBeenCalled()
    fireEvent.click(button('保存修改'))
    await screen.findByText(/保留小数点/)
    expect(edit).toHaveBeenCalledExactlyOnceWith(target, mine.id, edited.text, mine.text)
    expect(change).toHaveBeenLastCalledWith(file.assetId, [note, edited])
    expect(draft).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByText(/保留小数点/))
    fireEvent.click(button('引用到会话'))
    expect(draft).toHaveBeenCalledExactlyOnceWith([{ file, note: edited, number: 2 }])
    fireEvent.click(button('编辑标注'))
    fireEvent.click(button('取消'))
    expect(edit).toHaveBeenCalledOnce()
  })

  it('preserves an edit across a conflict and requires explicit review of the new text before retrying', async () => {
    mockDialog()
    const { api, get } = setup()
    const mine = { ...note, canEdit: true, resolved: true }
    const changed = { ...mine, text: '另一窗口已修改' }
    const edited = { ...mine, text: '本地草稿' }
    get.mockResolvedValueOnce({ file, notes: [mine], invites: [] })
      .mockResolvedValueOnce({ file, notes: [changed], invites: [] })
      .mockResolvedValue({ file, notes: [edited], invites: [] })
    const edit = vi.spyOn(api, 'editReviewNote')
      .mockRejectedValueOnce(new ApiError('版本冲突', 409)).mockResolvedValue(edited)
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} />)
    fireEvent.click(await screen.findByRole('button', { name: '标注列表' }))
    fireEvent.click(button('已解决'))
    fireEvent.click(button('编辑标注'))
    const input = screen.getByLabelText('标注内容') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: edited.text } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText(/请先核对最新内容/)
    expect(input.value).toBe(edited.text)
    expect(within(screen.getByRole('dialog')).getByText(changed.text)).toBeTruthy()
    expect(button('保存修改').hasAttribute('disabled')).toBe(true)
    expect(edit).toHaveBeenCalledExactlyOnceWith(target, mine.id, edited.text, mine.text)
    fireEvent.click(button('已核对，保留草稿继续编辑'))
    fireEvent.click(button('保存修改'))
    expect(edit).toHaveBeenLastCalledWith(target, mine.id, edited.text, changed.text)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText(edited.text)).toBeTruthy()
    expect(button('重开')).toBeTruthy()
  })

  it('keeps a draft available for copying if the selected note was removed in another pane', async () => {
    mockDialog()
    const { api, get } = setup()
    const edit = vi.spyOn(api, 'editReviewNote').mockRejectedValue(new ApiError('标注不存在', 404))
    get.mockResolvedValueOnce({ file, notes: [{ ...note, canEdit: true }], invites: [] })
      .mockResolvedValue({ file, notes: [], invites: [] })
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} />)
    fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }))
    fireEvent.click(screen.getByText(note.text))
    fireEvent.click(button('编辑标注'))
    const input = screen.getByLabelText('标注内容') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '保留草稿' } })
    fireEvent.click(button('保存修改'))
    await screen.findByText(/标注已被删除/)
    expect(button('保存修改').hasAttribute('disabled')).toBe(true)
    expect(input.value).toBe('保留草稿')
    expect(input.readOnly).toBe(true)
    expect(edit).toHaveBeenCalledOnce()
    fireEvent.click(button('取消'))
    fireEvent.click(button('标注列表'))
    expect(screen.getByText('还没有标注')).toBeTruthy()
  })

  it('confirms visitor note deletion, removes the open callout, and updates both panes and unsent citations', async () => {
    mockDialog()
    const { api, get, draft } = setup()
    const other = { ...note, id: 'other', text: '第二处' }
    const notes = [{ ...note, canEdit: false }, other]
    get.mockResolvedValue({ file, notes, invites: [] })
    const change = vi.fn()
    const remove = vi.spyOn(api, 'deleteReviewNote').mockResolvedValue()
    render(<>
      <ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/left'}
        onDraft={draft} onNotesChange={change} />
      <ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/right'} />
    </>)
    fireEvent.click((await screen.findAllByRole('button', { name: '标注列表（2 条未解决）' }))[0])
    fireEvent.click(screen.getByText(note.text))
    expect(screen.queryByRole('button', { name: '编辑标注' })).toBeNull()
    fireEvent.click(button('删除标注'))
    const dialog = screen.getByRole('dialog', { name: '删除这条标注？' })
    expect(within(dialog).getByText(note.author)).toBeTruthy()
    expect(within(dialog).getByText(note.text)).toBeTruthy()
    fireEvent.click(button('取消'))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(button('删除标注'))
    get.mockResolvedValue({ file, notes: [other], invites: [] })
    fireEvent.click(button('确认删除'))
    await waitFor(() => expect(screen.getAllByRole('button', { name: '标注列表（1 条未解决）' })).toHaveLength(2))
    expect(remove).toHaveBeenCalledExactlyOnceWith(target, note.id, note.text)
    expect(screen.queryByRole('region', { name: '当前标注' })).toBeNull()
    expect(change).toHaveBeenLastCalledWith(file.assetId, [other])
    expect(draft).not.toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: /标注列表/ })[0])
    fireEvent.click(button('引用到会话'))
    expect(draft).toHaveBeenCalledExactlyOnceWith([{ file, note: other, number: 1 }])
  })

  it('does not restore a deleted annotation when a delayed change succeeds and the following refresh fails', async () => {
    const { api, get } = setup()
    const change = vi.fn()
    let complete!: (value: typeof note) => void
    vi.spyOn(api, 'resolveReviewNote').mockImplementation(() => new Promise(resolve => { complete = resolve }))
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} onNotesChange={change} />)
    fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }))
    fireEvent.click(button('全部'))
    fireEvent.click(button('解决'))
    get.mockResolvedValueOnce({ file, notes: [], invites: [] }).mockRejectedValue(new ApiError('暂时不可用', 503))
    fireEvent.click(button('刷新标注'))
    await screen.findByText('还没有标注')
    await act(async () => { complete({ ...note, resolved: true }) })
    await screen.findByText('暂时不可用')
    expect(screen.queryByText(note.text)).toBeNull()
    expect(change).toHaveBeenLastCalledWith(file.assetId, [])
  })

  it('blocks deletion after a background refresh changes the original note', async () => {
    mockDialog()
    const { api, get } = setup()
    const remove = vi.spyOn(api, 'deleteReviewNote')
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} />)
    fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }))
    fireEvent.click(button('删除标注'))
    get.mockResolvedValue({ file, notes: [{ ...note, text: '其他窗口修改' }], invites: [] })
    fireEvent(document, new Event('visibilitychange'))
    await screen.findByText(/请先核对最新内容/)
    expect(button('确认删除').hasAttribute('disabled')).toBe(true)
    fireEvent.click(button('确认删除'))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(button('取消'))
    expect(screen.getByText('其他窗口修改')).toBeTruthy()
  })

  it('does not expose owner actions in a writable guest view even if canEdit is supplied', async () => {
    const { api, get } = setup()
    mockBlobUrl()
    get.mockResolvedValue({ file, notes: [{ ...note, canEdit: true }], invites: [], permission: 'comment' })
    render(<SharedReviewPage initialApi={api} token={token} />)
    fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }))
    expect(screen.getByText(note.text)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /删除标注|编辑标注|^解决$/ })).toBeNull()
    fireEvent.click(screen.getByText(note.text))
    expect(screen.queryByRole('button', { name: /删除标注|编辑标注|^解决$/ })).toBeNull()
  })

  it('references all unresolved annotations in one batch with original numbers and shows retryable draft errors', async () => {
    const { api, get, draft } = setup()
    const done = { ...note, id: 'done', resolved: true, text: '已调整' }
    const next = { ...note, id: 'next', text: '加个图例' }
    get.mockResolvedValue({ file, notes: [note, done, next], invites: [] })
    draft.mockImplementationOnce(() => { throw new Error('附件太多') })
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} onDraft={draft} />)
    fireEvent.click(await screen.findByRole('button', { name: '标注列表（2 条未解决）' }))
    const filters = within(screen.getByRole('group', { name: '筛选标注' })).getAllByRole('button')
    expect(filters.map(item => item.textContent)).toEqual(['全部', '未解决', '已解决'])
    expect(button('未解决').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByText(done.text)).toBeNull()
    expect(screen.getByText(next.text).closest('article')?.querySelector('b')?.textContent).toBe('3')
    fireEvent.click(button('全部'))
    expect(screen.getByText(done.text)).toBeTruthy()
    const batch = button('引用未解决标注')
    expect(batch.parentElement).toBe(button('标注整份文件').parentElement)
    fireEvent.click(batch)
    expect(screen.getByText('附件太多')).toBeTruthy()
    fireEvent.click(batch)
    expect(screen.queryByText('附件太多')).toBeNull()
    expect(draft).toHaveBeenLastCalledWith([{ file, note, number: 1 }, { file, note: next, number: 3 }])
    fireEvent.click(button('已解决'))
    expect(screen.queryByRole('button', { name: '引用未解决标注' })).toBeNull()
    fireEvent.click(button('引用到会话'))
    expect(draft).toHaveBeenLastCalledWith([{ file, note: done, number: 2 }])
    fireEvent.click(button('未解决'))
    expect(button('引用未解决标注')).toBeTruthy()
  })

  it('accepts only text selected inside this preview', async () => {
    const { api, get } = setup()
    const text = { ...file, mediaType: 'text/plain', name: '说明.txt', previewable: false }
    get.mockResolvedValue({ file: text, notes: [], invites: [] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('能看到的内容')))
    const add = vi.spyOn(api, 'addReviewNote').mockResolvedValue({ ...note, region: undefined, quote: '能看到的内容' })
    render(<><div>原对话的文字</div><ReviewableAttachment api={api} target={target} attachment={text} resolveUrl={() => '/text'} /></>)
    const inside = await screen.findByText('能看到的内容')
    expect(screen.queryByRole('button', { name: '引用选区' })).toBeNull()
    selectText(screen.getByText('原对话的文字'))
    expect(screen.queryByRole('button', { name: '标注' })).toBeNull()
    selectText(inside)
    fireEvent.click(button('标注'))
    fireEvent.click(button('改为整份文件'))
    expect(screen.queryByText('选中文字')).toBeNull()
    fireEvent.click(button('取消标注'))
    selectText(inside)
    fireEvent.click(button('标注'))
    fireEvent.change(screen.getByLabelText('标注内容'), { target: { value: note.text } })
    fireEvent.click(button('添加标注'))
    await waitFor(() => expect(add).toHaveBeenCalledWith(target, { text: note.text, quote: '能看到的内容' }))
  })

  it('accepts a webpage selection only after explicit confirmation and enforces the excerpt limit', async () => {
    const { api, get } = setup()
    const add = vi.spyOn(api, 'addReviewNote').mockResolvedValue(note)
    get.mockResolvedValue({ file: html, notes: [], invites: [] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<p>报名</p>')))
    render(<ReviewableAttachment api={api} target={target} attachment={html} resolveUrl={() => '/html'} />)
    const frame = await screen.findByTitle('HTML 交互预览')
    const port = { onmessage: vi.fn(), postMessage: vi.fn(), close: vi.fn() }
    vi.stubGlobal('MessageChannel', class { port1 = port; port2 = {} })
    Object.defineProperty(frame, 'contentWindow', { value: { length: 1, 0: { postMessage: vi.fn() } } })
    fireEvent.load(frame)
    const select = (text: string) => act(() => {
      port.onmessage({ data: { type: 'selection', x: 10, y: 20, text } })
    })
    select('📚'.repeat(501))
    expect(screen.getByText(/选中的原文缩短到 500 字以内/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '标注' })).toBeNull()
    select('报名')
    expect(screen.queryByLabelText('标注内容')).toBeNull()
    fireEvent.click(button('标注'))
    expect(add).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('标注内容'), { target: { value: '精简按钮' } })
    fireEvent.click(button('添加标注'))
    await screen.findByText('已添加标注')
    expect(add).toHaveBeenCalledExactlyOnceWith(target, { text: '精简按钮', quote: '报名' })
    expect(screen.queryByRole('button', { name: '标注' })).toBeNull()
  })

  it('opens the view matching an annotation without changing views for plain excerpts', async () => {
    const { api, get } = setup()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(500)
    const source = { ...note, text: '源码意见', region: { x: 0, y: 0, width: 0, height: 0,
      document: { kind: 'source' as const, line: 1 } } }
    const web = { ...note, id: 'web', text: '页面意见', region: { ...note.region,
      document: { kind: 'web' as const, viewport: { width: 600, height: 400, scrollX: 0, scrollY: 10 } } } }
    const excerpt = { ...note, id: 'quote', text: '选文意见', quote: '报名', region: undefined }
    get.mockResolvedValue({ file: html, notes: [source, web, excerpt], invites: [] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<p>报名</p>')))
    render(<ReviewableAttachment api={api} target={target} attachment={html} resolveUrl={() => '/html'} />)
    await screen.findByTitle('HTML 交互预览')
    const toggle = button('标注列表（3 条未解决）')
    fireEvent.click(toggle)
    fireEvent.click(screen.getByText(source.text))
    expect((await screen.findByRole('button', { name: '标注 1，第 1 行' })).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByTitle('HTML 交互预览')).toBeNull()
    fireEvent.click(toggle)
    fireEvent.click(screen.getByText(web.text))
    const frame = await screen.findByTitle('HTML 交互预览')
    expect(button('标注 2').getAttribute('aria-pressed')).toBe('true')
    const surface = frame.closest<HTMLElement>('.web-preview-surface')!
    expect([surface.style.width, surface.style.height]).toEqual(['600px', '400px'])
    expect(surface.style.transform).toBe('scale(0.8)')
    fireEvent.click(toggle)
    expect(surface.style.width).toBe('')
    fireEvent.click(screen.getByText(excerpt.text))
    expect(screen.getByTitle('HTML 交互预览')).toBe(frame)
  })

  it('keeps a later editor open when an earlier submission finishes', async () => {
    const { api, get } = setup()
    let complete!: (created: typeof note) => void
    vi.spyOn(api, 'addReviewNote').mockImplementation(() => new Promise(resolve => { complete = resolve }))
    get.mockResolvedValue({ file: html, notes: [], invites: [] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<p>报名</p>')))
    render(<ReviewableAttachment api={api} target={target} attachment={html} resolveUrl={() => '/html'} />)
    const page = (await screen.findByTitle('HTML 交互预览')).closest('.document-page')!
    Object.defineProperty(page, 'setPointerCapture', { value: vi.fn() })
    vi.spyOn(page, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 400))
    fireEvent.click(button('开启标注模式'))
    const place = (clientX: number) => {
      fireEvent.pointerDown(page, { button: 0, pointerId: 1, clientX, clientY: 80 })
      fireEvent.pointerUp(page, { button: 0, pointerId: 1, clientX, clientY: 80 })
    }
    place(20)
    fireEvent.change(screen.getByLabelText('标注内容'), { target: { value: '第一条' } })
    fireEvent.click(button('添加标注'))
    place(100)
    await act(async () => { complete(note) })
    const input = screen.getByLabelText('标注内容') as HTMLTextAreaElement
    expect(input.value).toBe('')
    expect(input.disabled).toBe(false)
    expect(button('退出标注模式').getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps the HTML source quote and draft when page capture is cancelled from the annotation bar', async () => {
    const { api, get } = setup()
    mockDialog()
    const source = '<button>报名</button>'
    const onSnapshot = vi.fn()
    const add = vi.spyOn(api, 'addReviewNote')
    get.mockResolvedValue({ file: html, notes: [], invites: [] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(source)))
    const view = render(<ReviewableAttachment api={api} target={target} attachment={html}
      viewId="source" resolveUrl={() => '/html'} onSnapshot={onSnapshot} />)
    await screen.findByRole('button', { name: '开启标注模式' })
    expect(screen.queryByRole('button', { name: '引用选区' })).toBeNull()
    await waitFor(() => expect(view.container.querySelector('pre[data-language="html"]')?.textContent).toBe(source))
    selectText(view.container.querySelector('pre')!)
    fireEvent.click(button('标注'))
    const input = screen.getByLabelText('标注内容')
    fireEvent.change(input, { target: { value: '改为立即报名' } })
    fireEvent.click(button('标注列表'))
    const capture = button('截图标注')
    expect(capture.textContent).toBe('截图标注')
    expect(screen.getByRole('region', { name: '文件标注' }).contains(capture)).toBe(true)
    fireEvent.click(capture)
    expect(screen.getByRole('dialog', { name: '截图标注' })).toBeTruthy()
    fireEvent.click(button('取消'))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(button('继续编辑草稿'))
    expect(screen.getByRole('region', { name: '文件标注' }).textContent).toContain(source)
    expect((screen.getByLabelText('标注内容') as HTMLTextAreaElement).value).toBe('改为立即报名')
    expect(onSnapshot).not.toHaveBeenCalled()
    expect(add).not.toHaveBeenCalled()
  })

  it('keeps Vue component annotations generic even when the source is highlighted as HTML', async () => {
    const { api, get } = setup()
    const vue = { ...html, name: '报名.vue' }
    get.mockResolvedValue({ file: vue, notes: [], invites: [] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<template>报名</template>')))
    const view = render(<ReviewableAttachment api={api} target={target} attachment={vue}
      resolveUrl={() => '/vue'} onSnapshot={vi.fn()} />)
    await waitFor(() => expect(view.container.querySelector('pre[data-language="html"]')).toBeTruthy())
    fireEvent.click(await screen.findByRole('button', { name: '标注列表' }))
    expect(button('截图标注').textContent).toBe('截图标注')
    expect(screen.queryByRole('button', { name: '引用选区' })).toBeNull()
  })

  it('allows HTML source annotations without offering capture when the session has no snapshot handler', async () => {
    const { api, get } = setup()
    const page = { ...html, name: '原型', mediaType: 'text/html; charset=utf-8' }
    get.mockResolvedValue({ file: page, notes: [], invites: [] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<p>报名</p>')))
    render(<ReviewableAttachment api={api} target={target} attachment={page} viewId="source" resolveUrl={() => '/html'} />)
    fireEvent.click(await screen.findByRole('button', { name: '标注列表' }))
    expect(screen.queryByRole('button', { name: /截图标注/ })).toBeNull()
  })

  it('keeps page capture out of a writable HTML guest preview', async () => {
    const { api, get, content } = setup()
    mockBlobUrl()
    const source = '<p>报名</p>'
    get.mockResolvedValue({ file: html, notes: [], invites: [], permission: 'comment' })
    content.mockResolvedValue(new Blob([source], { type: html.mediaType }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(source)))
    render(<SharedReviewPage initialApi={api} token={token} />)
    fireEvent.click(await screen.findByRole('button', { name: '标注列表' }))
    expect(screen.queryByRole('button', { name: /截图标注/ })).toBeNull()
    fireEvent.click(button('标注整份文件'))
    const input = screen.getByLabelText('标注内容')
    const author = screen.getByLabelText('访客昵称')
    const add = vi.spyOn(api, 'addReviewNote').mockResolvedValue(note)
    fireEvent.change(input, { target: { value: note.text } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(document.activeElement).toBe(author)
    expect(add).not.toHaveBeenCalled()
    fireEvent.change(author, { target: { value: '小李' } })
    fireEvent.click(button('添加标注'))
    await screen.findByText('已添加标注')
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ token }), { text: note.text, author: '小李' })
  })

  it('opens only the chosen annotation and labels image-wide notes separately from pinned ones', async () => {
    const { api, get } = setup()
    const general = { ...note, id: 'general', text: '整体字号偏小', region: undefined }
    get.mockResolvedValue({ file, notes: [note, general], invites: [] })
    render(<ReviewableAttachment api={api} target={target} attachment={file} resolveUrl={() => '/owner'} />)
    const toggle = await screen.findByRole('button', { name: '标注列表（2 条未解决）' })
    fireEvent.click(toggle)
    expect(screen.queryByRole('button', { name: '引用到会话' })).toBeNull()
    expect(screen.queryByRole('button', { name: '引用未解决标注' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /整张图/ }))
    expect(screen.getByRole('region', { name: '当前标注' }).textContent).toContain(general.text)
    expect(screen.getByText('整张图')).toBeTruthy()
    expect(screen.queryByText(note.text)).toBeNull()
    fireEvent.click(toggle)
    fireEvent.click(screen.getByText(note.text))
    expect(screen.getByRole('region', { name: '当前标注' }).textContent).toContain(note.text)
    expect(screen.queryByText('整张图')).toBeNull()
    expect(screen.queryByText(general.text)).toBeNull()
  })

  it('restores an unsent screenshot only via its owner review and attaches it when explicitly requested', async () => {
    const { api, draft, get } = setup()
    vi.spyOn(api, 'getSessionAttachment').mockRejectedValue(new ApiError('没有交付', 404))
    render(<SessionAttachmentPane {...target} api={api} active available review={{ onDraft: draft }} />)
    const img = await screen.findByAltText(file.name)
    expect(img.getAttribute('src')).toContain('/attachments/asset_1/review/content?preview=1')
    expect(get).toHaveBeenCalledWith(target, expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('button', { name: /标注列表/ }))
    fireEvent.click(button('引用到会话'))
    expect(draft).toHaveBeenCalledExactlyOnceWith([{ file, note, number: 1, includeOriginal: true }])
  })

  it('does not look up a private screenshot through a session share or after permission denial', async () => {
    const { api, draft, get } = setup()
    vi.spyOn(api, 'getSessionAttachment').mockRejectedValueOnce(new ApiError('禁止', 403)).mockRejectedValueOnce(new ApiError('不可见', 404))
    const view = render(<SessionAttachmentPane {...target} api={api} active available review={{ onDraft: draft }} />)
    await screen.findByText('禁止')
    view.unmount()
    render(<SessionAttachmentPane {...target} api={api} active available review={{ onDraft: draft }} viewToken="restricted" />)
    await screen.findByText('不可见')
    expect(get).not.toHaveBeenCalled()
  })

  it('keeps visitors out of the workspace, reuses a single view and drops the image on revocation', async () => {
    const { api, get, content } = setup()
    const revoke = mockBlobUrl()
    const me = vi.spyOn(api, 'me')
    window.history.replaceState(null, '', '/?preview=review#review=' + token)
    render(<App initialApi={api} />)
    const img = await screen.findByAltText(file.name)
    expect(img.getAttribute('src')).toBe('blob:review-test')
    expect(screen.queryByLabelText('标注内容')).toBeNull()
    expect(screen.queryByText('分享')).toBeNull()
    expect(screen.queryByRole('link', { name: '下载原图' })).toBeNull()
    expect(screen.queryByRole('button', { name: '开启标注模式' })).toBeNull()
    fireEvent.click(button('标注列表（1 条未解决）'))
    expect(screen.queryByText('标注整份文件')).toBeNull()
    expect(screen.queryByText('引用到会话')).toBeNull()
    expect(screen.queryByText('引用未解决标注')).toBeNull()
    expect(content.mock.calls[0][0]).toBe(get.mock.calls[0][0])
    get.mockResolvedValue({ file, notes: [], invites: [], permission: 'comment' })
    act(() => {
      window.history.replaceState(null, '', '/?preview=review#review=arvtok_' + 'b'.repeat(32))
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    await screen.findByRole('button', { name: '开启标注模式' })
    expect(get.mock.calls.at(-1)?.[0]).not.toEqual(get.mock.calls[0][0])
    expect(me).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    get.mockRejectedValue(new ApiError('gone', 410))
    fireEvent.click(screen.getByRole('button', { name: /标注列表/ }))
    fireEvent.click(button('刷新标注'))
    await screen.findByText(/链接已失效/)
    expect(screen.queryByAltText(file.name)).toBeNull()
    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(2))
  })

  it('verifies the project account before accessing the file and never falls back to anonymous', async () => {
    const { api, get, content } = setup()
    vi.spyOn(api, 'me').mockRejectedValue(new ApiError('未登录', 401))
    render(<SharedReviewPage initialApi={api} token={'arptok_' + 'a'.repeat(32)} />)
    await screen.findByText(/请先登录受邀的项目账号/)
    expect(get).not.toHaveBeenCalled()
    expect(content).not.toHaveBeenCalled()
  })
})
