import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { deliveredPreview, formatPreview, maxModelBytes, maxPdfBytes, maxTextBytes } from './attachment-preview'
import { AttachmentPreview, DeliveredFileLink, MessageAttachments } from './conversation-attachments'
import { PersonalPluginProvider } from './personal-plugin-context'
import type { PersonalPreviewPlugin } from './preview-plugin-contract'

const file = { assetId: 'asset-1', name: 'result.js', mediaType: 'text/plain; charset=utf-8', size: 120, previewable: false }
const resolveUrl = (id: string, preview: boolean) => '/share/' + id + '?viewToken=guest' + (preview ? '&preview=1' : '')
const url = resolveUrl(file.assetId, true)
const download = resolveUrl(file.assetId, false)

async function chooseView(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: /预览视图/ }))
  fireEvent.click(await screen.findByRole('option', { name }))
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('attachment formats', () => {
  it.each(['js', 'mjs', 'jsx', 'ts', 'TSX', 'go', 'py', 'css', 'html', 'xml', 'sh', 'toml', 'yaml', 'sql'])(
    'recognizes .%s source even with a generic content type', ext => {
      expect(deliveredPreview({ ...file, name: 'example.' + ext })).toBe('code')
      expect(deliveredPreview({ ...file, name: 'example.' + ext, mediaType: 'application/octet-stream' })).toBe('code')
    },
  )

  it('limits expensive previews and never enables a binary renderer by filename alone', () => {
    for (const name of ['report.pdf', 'clip.mp4', 'music.mp3', 'diagram.svg', 'image.png', 'budget.xlsx']) {
      expect(deliveredPreview({ ...file, name, mediaType: 'application/octet-stream', previewable: true })).toBeUndefined()
    }
    expect(deliveredPreview({ ...file, mediaType: 'image/svg+xml', previewable: true })).toBeUndefined()
    expect(deliveredPreview({ ...file, size: maxTextBytes + 1 })).toBeUndefined()
    expect(deliveredPreview({ ...file, size: -1 })).toBeUndefined()
    const pdf = { ...file, name: 'report.pdf', mediaType: 'application/pdf' }
    expect(deliveredPreview({ ...pdf, size: maxPdfBytes + 1 })).toBeUndefined()
    expect(deliveredPreview({ ...pdf, size: undefined })).toBeUndefined()
    expect(deliveredPreview(pdf)).toBe('pdf')
  })

  it('keeps the original numbers, strings and duplicate keys when formatting JSON lines', () => {
    const source = '{"id":9007199254740993,"id":-0}\n{"v":"<img src=bad>"}'
    expect(formatPreview('jsonl', source)?.formatted).toBe('{\n  "id": 9007199254740993,\n  "id": -0\n}\n\n{\n  "v": "<img src=bad>"\n}')
    expect(formatPreview('jsonl', source + '\n{bad}')?.notice).toContain('原文')
    expect(formatPreview('json', '['.repeat(300) + ']'.repeat(300))?.notice).toContain('原文')
    expect(formatPreview('json', '0'.repeat(130 * 1024))).toBeUndefined()
  })

  it('uses explicit delimiters, handles quoted cells and bounds rows and columns', () => {
    expect(formatPreview('tsv', 'one,two\tthree\n\t"value,with,commas"')?.table?.rows)
      .toEqual([['one,two', 'three'], ['', 'value,with,commas']])
    expect(formatPreview('csv', 'a,b,\r\n"x,y","m\r\n""n""",\r\n')?.table)
      .toEqual({ rows: [['a', 'b', ''], ['x,y', 'm\r\n"n"', '']], truncated: false })
    expect(formatPreview('csv', 'a,b\nc,"unfinished')?.notice).toContain('原文')
    const tall = formatPreview('csv', 'x,y\n'.repeat(5000))?.table
    expect(tall?.truncated).toBe(true)
    expect(tall?.rows).toHaveLength(200)
    const wide = formatPreview('csv', 'x,'.repeat(5000))?.table
    expect(wide?.truncated).toBe(true)
    expect(wide?.rows[0]).toHaveLength(40)
  })
})

describe('attachment preview pane', () => {
  it('opens links, delivered rows and user uploads through the same action while retaining downloads', () => {
    const onPreview = vi.fn()
    const actions = { onPreview, resolveUrl }
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    render(<>
      <DeliveredFileLink attachment={file} label="打开脚本" {...actions} />
      <MessageAttachments attachments={[file]} delivered {...actions} />
      <MessageAttachments attachments={[file]} {...actions} />
    </>)
    for (const name of ['打开脚本', '预览文件 result.js', '预览附件 result.js']) {
      fireEvent.click(screen.getByRole('button', { name }))
    }
    expect(onPreview.mock.calls).toEqual([[file], [file], [file]])
    expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([download, download])
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('highlights TypeScript without changing whitespace, copy text or the download link', async () => {
    const source = '// 说明\r\nexport async function rebuild(id: string): Promise<number> {\r\n\treturn id === "live" ? 42 : 0\r\n}\r\n'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(source)))
    const view = render(<AttachmentPreview attachment={{ ...file, name: 'projection.helper.TS' }} resolveUrl={resolveUrl} />)
    await waitFor(() => expect(view.container.querySelector('pre[data-language="ts"] .tok-keyword')?.textContent).toBe('export'))
    const pre = view.container.querySelector('pre')!
    expect(pre.textContent).toBe(source)
    expect(pre.querySelector('.tok-comment')?.textContent).toContain('说明')
    expect(pre.querySelector('.tok-type')).toBeTruthy()
    expect(pre.querySelector('.tok-string')?.textContent).toBe('"live"')
    expect(pre.querySelector('.tok-number')?.textContent).toBe('42')
    const link = screen.getByRole('link', { name: '下载文件' })
    expect(link.getAttribute('href')).toBe(download)
    expect(link.closest('.conversation-heading')).toBeTruthy()
    expect(view.container.querySelector('.attachment-preview-actions')).toBeNull()
  })

  it.each([
    ['py', 'def greet():\n    return "你好"\n'],
    ['go', 'package main\nfunc main() { println("go") }\n'],
    ['sql', 'SELECT * FROM jobs WHERE id = 12;'],
    ['tsx', 'export const App = () => <div title="Hello" />'],
    ['yml', 'title: "example"\nenabled: true\n'],
  ])('colors .%s files without changing the source', async (ext, source) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(source)))
    const view = render(<AttachmentPreview attachment={{ ...file, name: 'source.' + ext }} resolveUrl={resolveUrl} />)
    await waitFor(() => expect(view.container.querySelector('pre span[class^="tok-"]')).toBeTruthy())
    expect(view.container.querySelector('pre')?.textContent).toBe(source)
  })

  it.each([['notes.txt', 'const n = 42'], ['big.ts', 'const n = 42;\n'.repeat(10_000)]])(
    'keeps %s in plain text', async (name, source) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(source)))
      const view = render(<AttachmentPreview attachment={{ ...file, name, size: source.length }} resolveUrl={resolveUrl} />)
      await waitFor(() => expect(view.container.querySelector('pre')?.textContent).toBe(source))
      expect(view.container.querySelector('pre span')).toBeNull()
    },
  )

  it('opens HTML in an isolated frame and switches to literal highlighted source without fetching again', async () => {
    const source = '<script>window.open("bad")</script><svg onload="bad()" /><img src="https://tracker.invalid" />'
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(source))
    vi.stubGlobal('fetch', fetcher)
    const view = render(<AttachmentPreview attachment={{ ...file, name: 'index.html', mediaType: 'text/html' }} resolveUrl={resolveUrl} />)
    const frame = await screen.findByTitle('HTML 交互预览')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(view.container.querySelector('.attachment-preview-stage :is(script, img, object, a)')).toBeNull()
    await chooseView('源码')
    await waitFor(() => expect(view.container.querySelector('pre[data-language="html"] span')).toBeTruthy())
    expect(view.container.querySelector('pre')?.textContent).toBe(source)
    expect(view.container.querySelector('.attachment-preview-stage :is(svg, script, img, iframe, object, a)')).toBeNull()
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ redirect: 'error', credentials: 'include' }))
    expect(screen.getByRole('link', { name: '下载文件' }).getAttribute('href')).toBe(download)
  })

  it('anchors a highlighted line without inserting controls or replacing whitespace in the source', async () => {
    const source = 'const a = 1\r\n\r\n\tconst b = "你好"\r\n'
    const onPlace = vi.fn()
    const review = { pins: [], placing: true, onPlace, onSelect: vi.fn() }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(source)))
    const view = render(<AttachmentPreview attachment={file} resolveUrl={resolveUrl} imageReview={review} />)
    const token = await screen.findByText('"你好"')
    const caret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint')
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true, value: () => ({ offsetNode: token.firstChild, offset: 2 }),
    })
    try {
      fireEvent.click(token)
      expect(onPlace).toHaveBeenCalledWith({
        x: 0, y: 0, width: 0, height: 0, document: { kind: 'source', line: 3, excerpt: 'const b = "你好"' },
      })
      expect(view.container.querySelector('pre')?.textContent).toBe(source)
    } finally {
      if (caret) Object.defineProperty(document, 'caretPositionFromPoint', caret)
      else Reflect.deleteProperty(document, 'caretPositionFromPoint')
    }
  })

  it('uses line annotations on raw text when invalid JSON cannot use the preferred tree view', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{"truncated":')))
    const view = render(<AttachmentPreview attachment={{ ...file, name: 'data.json' }} resolveUrl={resolveUrl}
      viewId="tree" imageReview={{ pins: [], placing: true, onPlace: vi.fn(), onSelect: vi.fn() }} />)
    await screen.findByText(/JSON 格式有误/)
    expect(view.container.querySelector('.source-review.is-placing')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /预览视图/ })).toBeNull()
  })

  it('renders inert CSV cells and switches between table and source without fetching twice', async () => {
    const source = '\uFEFF名称,内容\r\n"甲,乙","<script>bad()</script>"\r\n数据,=A2'
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(source))
    vi.stubGlobal('fetch', fetcher)
    const view = render(<AttachmentPreview attachment={{ ...file, name: 'data.csv' }} resolveUrl={resolveUrl} />)
    await screen.findByRole('columnheader', { name: '名称' })
    expect(screen.getByRole('cell', { name: '甲,乙' })).toBeTruthy()
    expect(screen.getByRole('cell', { name: '<script>bad()</script>' })).toBeTruthy()
    expect(screen.getByRole('cell', { name: '=A2' })).toBeTruthy()
    expect(view.container.querySelector('script')).toBeNull()
    await chooseView('原文')
    expect(view.container.querySelector('pre')?.textContent).toBe(source.slice(1))
    await chooseView('表格')
    expect(screen.getByRole('table')).toBeTruthy()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('resets preview state when a different asset opens and rejects binary text', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('{"id":1}'))
      .mockResolvedValueOnce(new Response('{"id":2}'))
      .mockResolvedValueOnce(new Response('data\0data'))
    vi.stubGlobal('fetch', fetcher)
    const json = { ...file, name: 'data.json' }
    const view = render(<AttachmentPreview attachment={json} resolveUrl={resolveUrl} />)
    await chooseView('原文')
    expect(view.container.querySelector('pre')?.textContent).toBe('{"id":1}')
    view.rerender(<AttachmentPreview attachment={{ ...json, assetId: 'next' }} resolveUrl={resolveUrl} />)
    expect(view.container.querySelector('pre')).toBeNull()
    await screen.findByRole('button', { name: /预览视图.*树形/ })
    await chooseView('格式化')
    expect(view.container.querySelector('pre')?.textContent).toBe('{\n  "id": 2\n}')
    view.rerender(<AttachmentPreview attachment={{ ...file, assetId: 'binary' }} resolveUrl={resolveUrl} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('link').getAttribute('href')).toBe(resolveUrl('binary', false))
  })

  it.each([
    ['clip.mp4', 'video/mp4', 'video'], ['clip.webm', 'video/webm', 'video'],
    ['song.mp3', 'audio/mpeg', 'audio'], ['sound.wav', 'audio/wave', 'audio'], ['sample.ogg', 'application/ogg', 'audio'],
  ])('plays %s only on demand with the scoped URL and an error fallback', (name, mediaType, tag) => {
    const view = render(<AttachmentPreview attachment={{ ...file, name, mediaType }} resolveUrl={resolveUrl} />)
    const media = view.container.querySelector<HTMLMediaElement>(tag)!
    expect(media.getAttribute('src')).toBe(url)
    expect(media.autoplay).toBe(false)
    expect(media.controls).toBe(true)
    expect(media.preload).toBe('metadata')
    fireEvent.error(media)
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByRole('link').getAttribute('href')).toBe(download)
  })
})

describe('personal preview choices', () => {
  const plugin: PersonalPreviewPlugin = {
    id: 'custom', name: '自定义', type: 'preview', version: '1.0.0', entry: 'index.html',
    enabled: true, sha256: 'a'.repeat(64), extensions: ['xyz', 'csv', 'png', 'docx'],
  }
  const viewId = 'personal:' + plugin.sha256
  const other = { ...plugin, id: 'second', name: '第二个', sha256: 'b'.repeat(64) }
  const unknown = { ...file, name: 'result.xyz', mediaType: 'application/octet-stream' }
  const csv = { ...file, name: 'items.csv' }

  function account(plugins = [plugin]) {
    const api = new PlatformApi()
    vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'User', email: 'owner@example.org' })
    const list = vi.spyOn(api, 'previewPlugins').mockResolvedValue(plugins)
    const detail = vi.spyOn(api, 'previewPlugin').mockResolvedValue({ ...plugin, html: '<p>Preview</p>' })
    const fetcher = vi.fn(async () => new Response('name,value\nrow,42'))
    vi.stubGlobal('fetch', fetcher)
    return { api, detail, list, fetcher }
  }

  it('adds personal choices after built-ins and preserves the table when switching back', async () => {
    const { api, detail, fetcher } = account()
    render(<PersonalPluginProvider api={api}><AttachmentPreview attachment={csv} resolveUrl={resolveUrl} /></PersonalPluginProvider>)
    await screen.findByRole('table')
    expect(detail).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /预览视图/ }))
    const options = await screen.findAllByRole('option')
    expect(options.map(option => option.textContent)).toEqual(['表格', '原文', '个人 · 自定义'])
    fireEvent.click(options[2])
    await screen.findByText('个人插件')
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    expect(fetcher).toHaveBeenNthCalledWith(1, url, expect.anything())
    expect(fetcher).toHaveBeenNthCalledWith(2, download, expect.anything())
    expect(screen.queryByRole('table')).toBeNull()
    await chooseView('表格')
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.queryByText('个人插件')).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each([
    csv, { ...file, name: 'photo.png', mediaType: 'image/png', previewable: true },
    { ...file, name: 'report.docx', mediaType: 'application/zip' },
  ])('does not mount or fetch the built-in when restoring a plugin on $name', async attachment => {
    const { api, fetcher } = account()
    const view = render(<PersonalPluginProvider api={api}>
      <AttachmentPreview attachment={attachment} viewId={viewId} resolveUrl={resolveUrl} />
    </PersonalPluginProvider>)
    await screen.findByText('个人插件')
    await waitFor(() => expect(fetcher).toHaveBeenCalledExactlyOnceWith(download, expect.anything()))
    expect(view.container.querySelector('.attachment-preview-stage :is(table, img, .office-document)')).toBeNull()
    expect(screen.getByRole('button', { name: /预览视图.*个人/ })).toBeTruthy()
  })

  it('pins a single match and never passes the open file to a replacement plugin', async () => {
    const { api, list, detail, fetcher } = account()
    const save = vi.fn()
    render(<PersonalPluginProvider api={api}>
      <AttachmentPreview attachment={unknown} resolveUrl={resolveUrl} onViewChange={save} />
    </PersonalPluginProvider>)
    await screen.findByText('个人插件')
    expect(save).toHaveBeenCalledExactlyOnceWith(viewId)
    list.mockResolvedValue([other])
    fireEvent(document, new Event('visibilitychange'))
    await screen.findByText(/此插件已停用或版本已变更/)
    expect(screen.getByRole('link', { name: '下载文件' }).getAttribute('href')).toBe(download)
    expect(screen.getByRole('button', { name: /选择预览视图/ })).toBeTruthy()
    expect(detail).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps a pending choice across remounting a workspace pane with only one remaining match', async () => {
    const { api, list, detail, fetcher } = account([plugin, other])
    const save = vi.fn()
    const pane = render(<PersonalPluginProvider api={api}>
      <AttachmentPreview attachment={unknown} resolveUrl={resolveUrl} onViewChange={save} />
    </PersonalPluginProvider>)
    await screen.findByText('请选择预览视图。')
    expect(save).toHaveBeenCalledExactlyOnceWith('choose')
    pane.unmount()
    list.mockResolvedValue([other])
    render(<PersonalPluginProvider api={api}>
      <AttachmentPreview attachment={unknown} resolveUrl={resolveUrl} viewId="choose" />
    </PersonalPluginProvider>)
    await screen.findByText('请选择预览视图。')
    expect(detail).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('keeps requiring a choice for multiple matches even if one is removed', async () => {
    const { api, list, detail, fetcher } = account([plugin, other])
    render(<PersonalPluginProvider api={api}>
      <AttachmentPreview attachment={unknown} resolveUrl={resolveUrl} />
    </PersonalPluginProvider>)
    await screen.findByText('请选择预览视图。')
    list.mockResolvedValue([plugin])
    fireEvent(document, new Event('visibilitychange'))
    fireEvent.click(screen.getByRole('button', { name: /选择预览视图/ }))
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    expect(fetcher).not.toHaveBeenCalled()
    expect(detail).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('option', { name: '个人 · 自定义' }))
    await screen.findByText('个人插件')
  })

  it('falls back to the built-in when the selected plugin is no longer available', async () => {
    const { api, detail, fetcher } = account()
    render(<PersonalPluginProvider api={api}>
      <AttachmentPreview attachment={csv} viewId={'personal:' + 'c'.repeat(64)} resolveUrl={resolveUrl} />
    </PersonalPluginProvider>)
    await screen.findByRole('table')
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(url, expect.anything())
    expect(detail).not.toHaveBeenCalled()
  })

  it('offers matched unknown files and delivered plugin trials only on demand', async () => {
    const { api, detail, fetcher } = account()
    const archive = { ...file, name: 'example.fsplugin.zip', assetId: 'archive', mediaType: 'application/zip' }
    const regular = { ...archive, assetId: 'ordinary', name: 'example.zip' }
    const onPreview = vi.fn()
    const actions = { onPreview, resolveUrl }
    render(<PersonalPluginProvider api={api}>
      <DeliveredFileLink attachment={unknown} label="打开文件" {...actions} />
      <MessageAttachments attachments={[unknown, archive, regular]} delivered {...actions} />
      <MessageAttachments attachments={[unknown]} {...actions} />
    </PersonalPluginProvider>)
    for (const name of ['打开文件', '预览文件 result.xyz', '预览附件 result.xyz']) {
      fireEvent.click(await screen.findByRole('button', { name }))
    }
    expect(onPreview.mock.calls).toEqual([[unknown], [unknown], [unknown]])
    expect(screen.getByRole('button', { name: '试用预览插件' })).toBeTruthy()
    expect(screen.getAllByRole('link')).toHaveLength(4)
    expect(fetcher).not.toHaveBeenCalled()
    expect(detail).not.toHaveBeenCalled()
  })
})

it('only enables the 3D viewer for a bounded model recognized by the controller', () => {
  for (const mediaType of ['model/gltf-binary', 'model/stl']) {
    const file = { assetId: 'model', name: 'part.glb', mediaType, previewable: false, size: maxModelBytes }
    expect(deliveredPreview(file)).toBe('model')
    expect(deliveredPreview({ ...file, mediaType: 'application/octet-stream' })).toBeUndefined()
    expect(deliveredPreview({ ...file, size: 0 })).toBeUndefined()
    expect(deliveredPreview({ ...file, size: maxModelBytes + 1 })).toBeUndefined()
  }
})

it('uses the same heading for annotations across previews without a bottom bar', () => {
  const attachment = { ...file, name: 'part.glb', mediaType: 'model/gltf-binary' }
  const renderFile = (mediaType: string) => <AttachmentPreview attachment={{ ...attachment, mediaType, previewable: true }}
    resolveUrl={resolveUrl} reviewBar={<div className="review-bar" />} />
  const pane = render(renderFile('model/gltf-binary'))
  for (const mediaType of ['model/gltf-binary', 'model/stl', 'image/png', 'video/mp4', 'text/plain']) {
    pane.rerender(renderFile(mediaType))
    expect(pane.container.querySelector('.conversation-heading .review-bar')).toBeTruthy()
    expect(pane.container.querySelector('.attachment-preview-stage + .review-bar')).toBeNull()
    expect(!!pane.container.querySelector('.attachment-preview-stage.is-spatial'))
      .toBe(mediaType.startsWith('model/') || mediaType === 'image/png')
  }
})
