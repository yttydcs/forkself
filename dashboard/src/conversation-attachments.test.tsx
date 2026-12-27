import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deliveredPreview, formatPreview, maxModelBytes, maxPdfBytes, maxTextBytes } from './attachment-preview'
import { AttachmentPreview, DeliveredFileLink, MessageAttachments } from './conversation-attachments'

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
