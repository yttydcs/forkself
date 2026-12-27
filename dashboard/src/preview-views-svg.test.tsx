import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { maxSvgBytes } from './attachment-preview'
import { SvgPreview } from './preview-views-svg'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('SVG graphic view', () => {
  it('uses only a checked local image and reuses zoom, minimap and image review', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:checked')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    let measure!: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(update: () => void) { measure = update }
      observe() {}
      disconnect() {}
    })
    const source = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="800" height="400">' +
      '<defs><linearGradient id="color"><stop stop-color="blue"/></linearGradient></defs>' +
      '<style>.box { stroke: black }</style><rect class="box" width="100" height="100" fill="url(#color)"/></svg>'
    const review = {
      placing: false,
      pins: [{ id: 'note', number: 1, x: .5, y: .5, width: 0, height: 0 }],
      onPlace: vi.fn(), onSelect: vi.fn(),
    }
    const { container, unmount } = render(<SvgPreview source={source} alt="图形" review={review} />)
    const img = screen.getByRole('img', { name: '图形' })
    expect(img.getAttribute('src')).toBe('blob:checked')
    expect(container.querySelector('svg rect.box')).toBeNull()
    expect(create).toHaveBeenCalledTimes(1)
    const blob = create.mock.calls[0][0] as Blob
    expect(blob.type).toEqual('image/svg+xml')
    expect(await blob.text()).toContain('url(#color)')
    const viewport = screen.getByRole('button', { name: '查看原始大小' })
    Object.defineProperties(viewport, { clientWidth: { value: 600 }, clientHeight: { value: 400 } })
    Object.defineProperties(img, { naturalWidth: { value: 800 }, naturalHeight: { value: 400 } })
    act(measure)
    fireEvent.load(img)
    expect(screen.getByRole('button', { name: '图片小地图' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '标注 1' }))
    expect(review.onSelect).toHaveBeenCalledWith('note')
    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:checked')
  })

  it('handles SVG snippets without a namespace and revokes the previous URL on a change', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:snippet')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const { rerender } = render(<SvgPreview source="<svg><path/></svg>" alt="图形" />)
    expect(await (create.mock.calls[0][0] as Blob).text()).toContain('xmlns="http://www.w3.org/2000/svg"')
    rerender(<SvgPreview source="<invalid/>" alt="图形" />)
    expect(revoke).toHaveBeenCalledWith('blob:snippet')
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it.each([
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="run()"/>',
    '<svg><foreignObject><div/></foreignObject></svg>',
    '<svg><image href="https://example.com/a.png"/></svg>',
    '<svg><use href="&#x68;ttps://example.com/a"/></svg>',
    '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="javascript:run()"/></svg>',
    '<svg xml:base="https://example.com"><use href="#test"/></svg>',
    '<svg><style>@import "https://example.com";</style></svg>',
    '<svg><style>.box{fill:u\\72l(https://example.com)}</style></svg>',
    '<svg><rect fill="url(https://example.com)"/></svg>',
    '<svg><animate attributeName="href"/></svg>',
    '<!DOCTYPE svg><svg/>',
    '<?xml-stylesheet href="external.css"?><svg/>',
    '<svg xmlns="http://www.w3.org/1999/xhtml"/>',
    '<svg><g></svg>',
  ])('rejects active, external or invalid content before issuing an image URL (%#)', source => {
    const create = vi.spyOn(URL, 'createObjectURL')
    render(<SvgPreview source={source} alt="图形" />)
    expect(screen.getByRole('alert').textContent).toContain('源码')
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    '<svg><text>' + '中'.repeat(maxSvgBytes / 2) + '</text></svg>',
    '<svg>' + '<circle/>'.repeat(6000) + '</svg>',
    '<svg>' + '<g>'.repeat(80) + '</g>'.repeat(80) + '</svg>',
  ])('bounds actual UTF-8 bytes, element count and nesting before rendering (%#)', source => {
    const create = vi.spyOn(URL, 'createObjectURL')
    render(<SvgPreview source={source} alt="图形" />)
    expect(screen.getByRole('alert').textContent).toContain('过大')
    expect(create).not.toHaveBeenCalled()
  })
})
