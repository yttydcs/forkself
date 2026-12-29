import { describe, expect, it } from 'vitest'
import {
  parseAttachmentReview, parseReviewElement, parseReviewNote, ReviewContractError, reviewNoteInput,
} from './attachment-review-contract'

const element = {
  tag: 'button', label: '提交', id: 'confirm', className: 'btn btn-primary _v2', color: '#123aBc', fontSize: '12.5px',
}
const region = { x: 0.1, y: 0.2, width: 0.25, height: 0.5, element }
const input = { text: '调整颜色', region }
const note = { ...input, id: 'n1', author: 'Tester', resolved: false, createdAt: '2026-12-01T01:02:03Z' }

describe('HTML screenshot element context', () => {
  it('preserves element context through write and snapshot parsing, without changing ordinary box notes', () => {
    expect(reviewNoteInput(input, false)).toEqual(input)
    expect(parseReviewNote(note)).toEqual(note)
    const target = { sessionId: 's1', assetId: 'a1' }
    const file = { assetId: 'a1', mediaType: 'image/png', size: 200, previewable: true }
    const oldNote = { ...note, id: 'n2', region: { x: 0, y: 0, width: 0, height: 0 } }
    const notes = [note, oldNote]
    const data = { file, notes, invites: [] }
    expect(parseAttachmentReview(data, target, () => file).notes).toEqual(notes)
    expect(parseAttachmentReview({ ...data, permission: 'view' }, { token: 't', clientId: 'v' }, () => file).notes).toEqual(notes)
    expect(() => parseAttachmentReview(data, target, () => ({ ...file, mediaType: 'text/html' }))).toThrow(ReviewContractError)
  })

  it('requires exactly one anchor and nonempty image bounds', () => {
    for (const invalid of [
      { width: 0, height: 0 }, { width: 0 }, { x: 0.9 },
      { document: { kind: 'pdf', page: 1 } },
      { model: { point: [0, 0, 0], yaw: 0, pitch: 0, zoom: 1 } },
    ]) {
      expect(() => parseReviewNote({ ...note, region: { ...region, ...invalid } })).toThrow(ReviewContractError)
    }
    expect(() => reviewNoteInput({ ...input, quote: 'other' }, false)).toThrow(ReviewContractError)
  })

  it('only allows bounded plain-text attributes, simple CSS identifiers and pixel sizes', () => {
    for (const valid of [
      { tag: 'price-item' },
      { tag: 'p'.repeat(32), id: 'a'.repeat(48), label: '📖'.repeat(80), fontSize: '1024px' },
    ]) expect(parseReviewElement(valid)).toEqual(valid)
    for (const invalid of [
      { tag: 'BUTTON' }, { tag: '3d' }, { tag: '<img>' }, { tag: 'p'.repeat(33) },
      { href: 'https://example.test' }, { value: 'not a label' }, { style: 'border: 0' },
      { id: '#a' }, { id: 'a'.repeat(49) }, { id: '3a' }, { className: 'a b c d' },
      { className: 'a  b' }, { className: '.active' }, { className: 'a ' + 'x'.repeat(49) },
      { label: '  ' }, { label: 'a\nb' }, { label: 'a\u2028b' }, { label: '\u202eabc' },
      { label: '📖'.repeat(81) }, { label: 1 }, { color: 'red' }, { color: '#fff' }, { color: '#00112233' },
      { fontSize: '12px;' }, { fontSize: '1e2px' }, { fontSize: '0px' }, { fontSize: '1024.1px' },
    ]) expect(() => parseReviewElement({ ...element, ...invalid })).toThrow(ReviewContractError)
  })
})
