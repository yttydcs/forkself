import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DocumentReview } from './document-review'
import OfficeDocument from './office-document'
import type { OfficePackage } from './office-package'

function documentPackage(parts: Record<string, string>, links: Record<string, string> = {}) {
  const pkg = {
    xml: (path: string) => new DOMParser().parseFromString(parts[path], 'application/xml'),
    has: (path: string) => path in parts,
    relationships: () => new Map(Object.entries(links)),
    image: vi.fn(() => 'data:image/png;base64,AA=='),
  }
  return pkg satisfies OfficePackage
}

describe('Office document preview', () => {
  it('renders document content without hyperlinks, deleted text, field instructions or external resources', () => {
    const pkg = documentPackage({
      'word/document.xml': `<w:document xmlns:w="word" xmlns:r="relationships" xmlns:a="drawing">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>汇总</w:t></w:r></w:p>
          <w:p><w:hyperlink r:id="external"><w:r><w:t>&lt;script&gt;</w:t></w:r></w:hyperlink>
            <w:r><w:instrText>external field</w:instrText></w:r>
            <w:del><w:r><w:t>deleted</w:t></w:r></w:del>
            <w:r><w:drawing><a:blip r:embed="img"/></w:drawing></w:r>
            <w:r><w:drawing><a:blip r:link="external"/></w:drawing></w:r>
          </w:p>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>一季度</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
        </w:body>
      </w:document>`,
    }, { img: 'word/media/picture.png' })
    const onPlace = vi.fn()
    const { container } = render(<DocumentReview overlay={{ pins: [], placing: true, onPlace, onSelect: vi.fn() }}>
      <OfficeDocument pkg={pkg} kind="docx" />
    </DocumentReview>)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('汇总')
    expect(screen.getByRole('cell').textContent).toBe('一季度')
    expect(Array.from(container.querySelectorAll('[data-review-block]'), node =>
      [node.firstElementChild?.tagName, node.getAttribute('data-review-block')])).toEqual([['H1', '1'], ['P', '2'], ['TABLE', '3']])
    const table = screen.getByRole('table')
    vi.spyOn(table.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 50))
    fireEvent.click(table, { clientX: 25, clientY: 25 })
    expect(onPlace).toHaveBeenCalledWith({
      x: .25, y: .5, width: 0, height: 0, document: { kind: 'docx', block: 3, excerpt: '一季度' },
    })
    expect(screen.getByText('<script>')).toBeTruthy()
    expect(container.textContent).not.toMatch(/deleted|external field/)
    expect(container.querySelector('a, script, iframe, object, embed')).toBeNull()
    expect(pkg.image).toHaveBeenCalledExactlyOnceWith('word/media/picture.png')
    expect(screen.getByRole('img').getAttribute('src')).toContain('data:image/png')
  })

  it('follows slide relationships, positions a picture and preserves controls across pages', () => {
    const slide = (body: string) => `<p:sld xmlns:p="presentation" xmlns:r="relationships" xmlns:a="drawing">
      <p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`
    const pkg = documentPackage({
      'ppt/presentation.xml': `<p:presentation xmlns:p="presentation" xmlns:r="relationships">
        <p:sldIdLst><p:sldId id="257" r:id="second"/><p:sldId id="256" r:id="first"/></p:sldIdLst>
        <p:sldSz cx="1000" cy="600"/></p:presentation>`,
      'ppt/slides/slide1.xml': slide('<p:sp><p:txBody><a:p><a:r><a:t>内容</a:t></a:r></a:p></p:txBody></p:sp>'),
      'ppt/slides/slide2.xml': slide(`<p:pic><p:blipFill><a:blip r:embed="cover"/></p:blipFill><p:spPr>
        <a:xfrm><a:off x="100" y="60"/><a:ext cx="800" cy="480"/></a:xfrm></p:spPr></p:pic>`),
    }, { first: 'ppt/slides/slide1.xml', second: 'ppt/slides/slide2.xml', cover: 'ppt/media/cover.png' })
    const pin = { id: 'mark', number: 3, x: .4, y: .25, width: 0, height: 0, document: { kind: 'pptx' as const, page: 2 } }
    const overlay = { pins: [pin], placing: false, onPlace: vi.fn(), onSelect: vi.fn() }
    const preview = (page?: number) => (
      <DocumentReview overlay={overlay} focus={page ? { id: pin.id, region: { ...pin, document: { kind: 'pptx', page } } } : undefined}>
        <OfficeDocument pkg={pkg} kind="pptx" />
      </DocumentReview>
    )
    const view = render(preview())
    expect(screen.getByRole('img').parentElement?.style.left).toBe('10%')
    expect(screen.queryByText('内容')).toBeNull()
    const next = screen.getByRole<HTMLButtonElement>('button', { name: '下一页' })
    fireEvent.click(next)
    expect(next.disabled).toBe(true)
    expect(screen.getByText('内容')).toBeTruthy()
    expect(screen.getByText('2 / 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '上一页' }))
    expect(screen.getByText('1 / 2')).toBeTruthy()
    view.rerender(preview(45))
    expect(screen.getByText('1 / 2')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '标注 3' })).toBeNull()
    view.rerender(preview(2))
    expect(screen.getByText('内容')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '标注 3' }))
    expect(overlay.onSelect).toHaveBeenCalledWith('mark')
    fireEvent.click(screen.getByRole('button', { name: '上一页' }))
    expect(screen.getByText('1 / 2')).toBeTruthy()
  })

  it('keeps navigation available if an individual slide cannot be read', () => {
    const pkg = documentPackage({
      'ppt/presentation.xml': `<p:presentation xmlns:p="presentation" xmlns:r="relationships">
        <p:sldIdLst><p:sldId r:id="missing"/><p:sldId r:id="ok"/></p:sldIdLst></p:presentation>`,
      'ppt/slides/slide2.xml': '<sld><cSld><spTree><sp><txBody><p><r><t>可显示</t></r></p></txBody></sp></spTree></cSld></sld>',
    }, { ok: 'ppt/slides/slide2.xml' })
    render(<OfficeDocument pkg={pkg} kind="pptx" />)
    expect(screen.getByRole('alert').textContent).toContain('无法读取幻灯片')
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(screen.getByText('可显示')).toBeTruthy()
  })

  it('rejects invalid document roots', () => {
    render(<OfficeDocument pkg={documentPackage({ 'word/document.xml': '<html/>' })} kind="docx" />)
    expect(screen.getByRole('alert').textContent).toContain('文档结构')
  })
})
