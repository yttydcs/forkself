import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deliveredPreview, maxOfficeBytes } from './attachment-preview'
import { reviewNoteInput } from './attachment-review-contract'
import { AttachmentPreview, DeliveredFileLink } from './conversation-attachments'
import { DocumentReview } from './document-review'
import { openOfficePackage } from './office-package'
import { formatReviewMessage } from './review-citation'

const file = { assetId: 'excel', name: '月度统计.XLSX', mediaType: 'application/zip', size: 2024, previewable: false }
const resolveUrl = (_id: string, preview: boolean) => '/authorized?viewToken=guest' + (preview ? '&preview=1' : '')
const entries = {
  '[Content_Types].xml': '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
  'xl/workbook.xml': '<workbook xmlns:r="urn:rel"><sheets><sheet name="汇总" r:id="a"/><sheet name="明细" r:id="b"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="a" Target="worksheets/a.xml"/><Relationship Id="b" Target="/xl/worksheets/b.xml"/><Relationship Id="ext" TargetMode="External" Target="https://example.org"/></Relationships>',
  'xl/worksheets/a.xml': '<worksheet><sheetData><row><c t="inlineStr"><is><t>每月汇总</t></is></c></row></sheetData></worksheet>',
  'xl/worksheets/b.xml': '<worksheet><sheetData><row r="2"><c r="B2"><f>SUM(B1)</f><v>42</v></c></row></sheetData></worksheet>',
}
function workbook(parts: Record<string, string> = {}) {
  return zipSync(Object.fromEntries(Object.entries({ ...entries, ...parts }).map(([k, v]) => [k, strToU8(v)])))
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('Office attachment preview', () => {
  it('routes only supported packages and opens a link on demand', () => {
    for (const ext of ['docx', 'pptx', 'xlsx']) expect(deliveredPreview({ ...file, name: 'sample.' + ext })).toBe(ext)
    expect(deliveredPreview({ ...file, size: maxOfficeBytes + 1 })).toBeUndefined()
    expect(deliveredPreview({ ...file, mediaType: 'text/plain' })).toBeUndefined()
    expect(deliveredPreview({ ...file, name: 'other.zip' })).toBe('archive')
    const open = vi.fn()
    render(<DeliveredFileLink attachment={file} label={file.name} resolveUrl={resolveUrl} onPreview={open} />)
    fireEvent.click(screen.getByRole('button', { name: file.name }))
    expect(open).toHaveBeenCalledWith(file)
  })

  it('opens the original, navigates to the marked sheet and shows the cached value and formula', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(new Uint8Array(workbook()), { headers: { 'Content-Type': 'application/zip' } }))
    vi.stubGlobal('fetch', fetcher)
    const region = { x: .1, y: .5, width: 0, height: 0, document: { kind: 'xlsx' as const, cell: 'B2', sheet: '明细', excerpt: '42' } }
    const overlay = { pins: [{ id: 'pin', number: 1, ...region }], placing: false, onSelect: vi.fn(), onPlace: vi.fn() }
    const viewer = <AttachmentPreview attachment={file} resolveUrl={resolveUrl} />
    const view = render(<DocumentReview overlay={overlay}>{viewer}</DocumentReview>)
    expect(await screen.findByText('每月汇总', { selector: '.office-cell-value' })).toBeTruthy()
    view.rerender(<DocumentReview overlay={overlay} focus={{ id: 'pin', region }}>{viewer}</DocumentReview>)
    expect(await screen.findByText('42')).toBeTruthy()
    expect(await screen.findByText('=SUM(B1)')).toBeTruthy()
    expect(screen.getByText('B2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '标注 1' }))
    expect(overlay.onSelect).toHaveBeenCalledWith('pin')
    fireEvent.click(screen.getByRole('button', { name: '汇总' }))
    await waitFor(() => expect(screen.getByText('每月汇总', { selector: '.office-cell-value' })).toBeTruthy())
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(resolveUrl('', false), expect.objectContaining({ credentials: 'include', redirect: 'error' }))
    expect(screen.getByRole('link', { name: '下载文件' }).getAttribute('href')).toBe(resolveUrl('', false))
  })

  it('refuses mismatched formats, XML entities, and unrelated external resources', () => {
    expect(() => openOfficePackage(workbook(), 'docx')).toThrow()
    expect(() => openOfficePackage(workbook({ '[Content_Types].xml': '<!DOCTYPE t><Types/>' }), 'xlsx')).toThrow()
    expect(() => openOfficePackage(new Uint8Array([1, 2]), 'xlsx')).toThrow()
    const pkg = openOfficePackage(workbook({ 'xl/embeddings/ignored.bin': 'unrelated' }), 'xlsx')
    expect(pkg.relationships('xl/workbook.xml').has('ext')).toBe(false)
    expect(pkg.has('xl/embeddings/ignored.bin')).toBe(false)
  })

  it('validates document positions and preserves context in manual citations', () => {
    const point = { x: .2, y: .5, width: 0, height: 0 }
    const input = (document: unknown) => reviewNoteInput({ text: '请核对', region: { ...point, document } } as Parameters<typeof reviewNoteInput>[0], false)
    expect(() => input({ kind: 'pdf', page: 0 })).toThrow()
    expect(() => input({ kind: 'xlsx', sheet: 'A', cell: 'XFE1' })).toThrow()
    const anchor = { kind: 'xlsx', sheet: '明细', cell: 'C3', excerpt: '120 · =SUM(C1:C2)' }
    expect(input(anchor).region?.document).toEqual(anchor)
    const note = { ...input(anchor), id: 'n', author: 'A', resolved: false, createdAt: '2026-12-25T00:00:00Z' }
    expect(formatReviewMessage('', [{ file, number: 1, note }])).toContain('明细 · C3「120 · =SUM(C1:C2)」')
    expect(input({ kind: 'pdf', page: 2 }).region?.document).toMatchObject({ page: 2 })
  })
})
