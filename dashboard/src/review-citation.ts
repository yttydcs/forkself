import type { DocumentAnchor, ReviewNote, ReviewRegion } from './attachment-review-contract'
import type { MessageAttachment } from './types'

export type ReviewCitation = { file: MessageAttachment; note: ReviewNote; number: number; includeOriginal?: boolean }

export type ComposerReview = {
  entries: readonly ReviewCitation[]
  onRemove: (entry: ReviewCitation) => void
  onOpen?: (file: MessageAttachment) => void
}

export function mergeCitations(current: ReviewCitation[], entries: readonly ReviewCitation[]) {
  const seen = new Set(current.map(entry => entry.note.id))
  const added = entries.filter(({ note }) => {
    if (seen.has(note.id)) return false
    seen.add(note.id)
    return true
  })
  return added.length ? [...current, ...added] : current
}

export function documentLocation(anchor: DocumentAnchor) {
  if (anchor.kind === 'source') return '源码 · 第 ' + anchor.line + ' 行'
  if (anchor.kind === 'web') return '网页预览'
  if (anchor.kind === 'xlsx') return anchor.sheet + ' · ' + anchor.cell
  if (anchor.kind === 'docx') return 'Word · 第 ' + anchor.block + ' 个内容块'
  return (anchor.kind === 'pptx' ? 'PPT' : 'PDF') + ' · 第 ' + anchor.page + ' 页'
}

export function reviewLocation(region: ReviewRegion) {
  if (region.model) return '模型表面坐标（中心归一化） ' + region.model.point.map(n => n.toFixed(4)).join(', ')
  const doc = region.document
  if (doc && (doc.kind === 'xlsx' || doc.kind === 'docx' || doc.kind === 'source')) {
    return documentLocation(doc) + (doc.excerpt ? '「' + doc.excerpt + '」' : '')
  }
  const percent = (n: number) => (n * 100).toFixed(1) + '%'
  const start = percent(region.x) + ', ' + percent(region.y)
  let origin = doc ? documentLocation(doc) + '，以该页左上角为原点，' : '以原图左上角为原点，'
  if (doc?.kind === 'web') {
    const { width, height, scrollX, scrollY } = doc.viewport
    origin = '网页预览 · ' + width + ' × ' + height + '，滚动偏移 (' + scrollX + ', ' + scrollY + ')，以视口左上角为原点，'
  }
  return origin + (region.width
    ? '左上角 ' + start + '，宽高 ' + percent(region.width) + ' × ' + percent(region.height)
    : '位置 ' + start)
}

const singleLine = (value: string) => value.replace(/[\r\n]+/g, ' ')

export function formatReviewMessage(text: string, entries: readonly ReviewCitation[]) {
  if (!entries.length) return text
  const blocks = entries.map(({ file, note, number }) => [
    '关于「' + singleLine(file.name || '文件') + '」的标注 #' + number + '（' + singleLine(note.author) + '，仅供参考）',
    note.region && reviewLocation(note.region),
    note.quote && '选中原文「' + singleLine(note.quote) + '」',
    note.text.split(/\r\n?|\n/).map(line => '> ' + line).join('\n'),
  ].filter(Boolean).join('\n'))
  return [text, ...blocks].filter(Boolean).join('\n\n')
}
