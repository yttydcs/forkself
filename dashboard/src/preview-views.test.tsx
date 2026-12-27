import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { deliveredPreview, formatPreview, maxFormattedChars, maxSvgBytes, maxTextBytes, previewLanguage } from './attachment-preview'
import { builtinPreviewPlugins, defaultPreviewViewId, previewViews } from './preview-views'
import { JsonTreePreview } from './preview-views-json'

const file = { assetId: 'asset', name: 'example.html', size: 100, mediaType: 'text/plain; charset=UTF-8' }

describe('built-in preview views', () => {
  it('installs each bundled preview plugin once across all of its file types', () => {
    const plugins = builtinPreviewPlugins()
    expect(plugins.map(plugin => plugin.id)).toEqual([
      'web', 'source', 'graphic', 'markdown', 'table', 'tree', 'formatted', 'archive',
      'pdf', 'docx', 'xlsx', 'pptx', 'image', 'model', 'audio', 'video',
    ])
    for (const plugin of plugins) {
      expect(plugin).toMatchObject({ type: 'preview', source: 'builtin', installed: true, enabled: true })
      expect(plugin).not.toHaveProperty('renderer')
    }
    expect(plugins.find(plugin => plugin.id === 'source')?.labels).toEqual(['源码', '原文'])
    expect(plugins.find(plugin => plugin.id === 'table')?.formats).toEqual(['CSV', 'TSV'])
  })

  it.each([
    ['archive', 'files.zip', 'application/zip', 'archive'],
    ['pdf', 'report.pdf', 'application/pdf', 'preview'],
    ['docx', 'report.docx', 'application/zip', 'download'],
    ['xlsx', 'book.xlsx', 'application/zip', 'download'],
    ['pptx', 'slides.pptx', 'application/zip', 'download'],
    ['image', 'image.png', 'image/png', 'preview'],
    ['model', 'part.glb', 'model/gltf-binary', 'preview'],
    ['audio', 'track.mp3', 'audio/mpeg', 'preview'],
    ['video', 'clip.mp4', 'video/mp4', 'preview'],
  ])('registers a renderer with the correct data source for %s', (id, name, mediaType, input) => {
    const views = previewViews({ ...file, name, mediaType, previewable: true })
    expect(views).toMatchObject([{
      id, type: 'preview', source: 'builtin', installed: true, enabled: true, input, renderer: expect.any(Function),
    }])
  })

  it.each([
    ['index.HTML', '<p>Hi</p>', ['web', 'source']],
    ['site.htm', '<p>Hi</p>', ['web', 'source']],
    ['component.vue', '<template />', ['source']],
    ['component.svelte', '<script />', ['source']],
    ['notes.md', '# Notes', ['markdown', 'source']],
    ['chart.SVG', '<svg/>', ['graphic', 'source']],
    ['data.csv', 'a,b', ['table', 'source']],
    ['data.tsv', 'a\tb', ['table', 'source']],
    ['item.json', '{"id":1}', ['tree', 'formatted', 'source']],
    ['items.jsonl', '1\n2', ['formatted', 'source']],
    ['notes.txt', 'abc', ['source']],
  ] as const)('orders the available views for %s', (name, content, ids) => {
    const attachment = { ...file, name }
    const format = formatPreview(deliveredPreview(attachment), content)
    const views = previewViews(attachment, format)
    expect(defaultPreviewViewId(attachment)).toBe(ids[0])
    expect(views.map(view => view.id)).toEqual(ids)
    for (const view of views) {
      expect(view).toMatchObject({ type: 'preview', source: 'builtin', input: 'text', renderer: expect.any(Function) })
      expect(view.label).toBeTruthy()
      expect(view.icon).toBeDefined()
      expect(view.layout).toBeTruthy()
    }
  })

  it('keeps the controller type and size checks ahead of view selection', () => {
    expect(defaultPreviewViewId({ ...file, name: 'page', mediaType: 'text/html' })).toBe('web')
    expect(defaultPreviewViewId({ ...file, size: maxTextBytes + 1 })).toBeUndefined()
    expect(previewViews({ ...file, mediaType: 'image/png' })).toEqual([])
    expect(previewViews({ ...file, name: 'report.pdf', mediaType: 'application/pdf' })).toMatchObject([{ id: 'pdf' }])
    const svg = { ...file, name: 'figure.svg', size: maxSvgBytes }
    for (const mediaType of ['image/svg+xml', 'text/plain', 'text/xml; charset=utf-8', 'application/xml']) {
      const attachment = { ...svg, mediaType }
      expect(deliveredPreview(attachment)).toBe('svg')
      expect(previewLanguage(attachment, 'svg')).toBe('xml')
      expect(previewViews(attachment)).toMatchObject([
        { id: 'graphic', layout: 'spatial' }, { id: 'source', layout: 'document' },
      ])
    }
    for (const mediaType of ['application/octet-stream', 'image/png', 'text/html']) {
      expect(previewViews({ ...svg, mediaType, previewable: true })).toEqual([])
    }
    for (const size of [0, undefined, 1.5, maxSvgBytes + 1]) expect(previewViews({ ...svg, size })).toEqual([])
  })

  it.each([
    ['a.json', '{broken}'], ['a.jsonl', '1\ninvalid'], ['a.csv', 'a,"unfinished'],
    ['a.json', '['.repeat(300) + ']'.repeat(300)], ['a.md', 'a'.repeat(maxFormattedChars + 1)],
  ])('removes unavailable views without dropping the original %s', (name, content) => {
    const attachment = { ...file, name }
    const format = formatPreview(deliveredPreview(attachment), content)
    expect(previewViews(attachment, format).map(view => view.id)).toEqual(['source'])
  })
})

describe('JSON tree view', () => {
  it('keeps duplicate keys, large numbers, negative zero and escaped strings intact', () => {
    const source = '{"id":9007199254740993,"id":-0,"nested":{"a\\": {":"<img src=bad>\\n]","empty":[]},"ok":false}'
    const { container } = render(<JsonTreePreview formatted={formatPreview('json', source)!.formatted!} />)
    expect(container.querySelectorAll('.tok-number')).toHaveLength(2)
    expect(screen.getByText('9007199254740993')).toBeTruthy()
    expect(screen.getByText('-0')).toBeTruthy()
    expect(screen.getByText('false')).toBeTruthy()
    const branch = screen.getByRole('button', { name: /nested/ })
    expect(branch.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('img')
    fireEvent.click(branch)
    expect(container.textContent).toContain('"a\\": {": "<img src=bad>\\n]"')
    expect(container.textContent).toContain('"empty": []')
    expect(container.querySelector('img')).toBeNull()
    fireEvent.click(branch)
    expect(container.textContent).not.toContain('img')
  })

  it('only mounts one page of a dense array until requested', () => {
    const source = '[' + '0,'.repeat(50_000) + '1]'
    const { container } = render(<JsonTreePreview formatted={formatPreview('json', source)!.formatted!} />)
    expect(container.querySelectorAll('.json-value')).toHaveLength(100)
    fireEvent.click(screen.getByRole('button', { name: '再显示 100 项' }))
    expect(container.querySelectorAll('.json-value')).toHaveLength(200)
    expect(container.textContent).toContain('[199] 0')
  })
})
