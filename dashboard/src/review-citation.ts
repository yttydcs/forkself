import type { DocumentAnchor, ReviewElement, ReviewNote, ReviewRegion } from './attachment-review-contract'
import type { ReplyReviewNote } from './reply-review-contract'
import type { MessageAttachment } from './types'

export type ReplyReviewCitation = { file?: never; note: ReplyReviewNote; number: number; includeOriginal?: never; directQuote?: boolean }
export type ReviewCitation = ReplyReviewCitation | { file: MessageAttachment; note: ReviewNote; number: number; includeOriginal?: boolean; directQuote?: boolean }

export function createDirectReplyQuoteCitation(sequence: number, quote: string, author = '直接引用'): ReplyReviewCitation {
  return {
    directQuote: true,
    number: 0,
    note: {
      id: `quote:${sequence}:${quote}`,
      sequence,
      text: '',
      quote,
      author,
      createdAt: new Date().toISOString(),
      resolved: false,
    },
  }
}

export type ComposerReview = {
  entries: readonly ReviewCitation[]
  onRemove: (entry: ReviewCitation) => void
  onOpen?: (file: MessageAttachment) => void
  onOpenReply?: (sequence: number) => void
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

type ReviewDrafts = Record<string, ReviewCitation[]>

export function reconcileReviewDrafts(current: ReviewDrafts, sessionId: string, assetId: string | null, notes: readonly ReviewNote[]) {
  const entries = current[sessionId]
  if (!entries?.some(entry => !entry.directQuote && (entry.file?.assetId ?? null) === assetId)) return current
  const positions = new Map(notes.map((note, index) => [note.id, { note, number: index + 1 }]))
  const next: ReviewCitation[] = []
  for (const entry of entries) {
    if (entry.directQuote || (entry.file?.assetId ?? null) !== assetId) {
      next.push(entry)
      continue
    }
    const found = positions.get(entry.note.id)
    if (!found) continue
    const { number, note } = found
    if (entry.number === number && entry.note.text === note.text && entry.note.resolved === note.resolved) {
      next.push(entry)
    } else if (entry.file) {
      next.push({ ...entry, note, number })
    } else {
      next.push({ note: { ...note, sequence: entry.note.sequence }, number })
    }
  }
  if (entries.length === next.length && entries.every((entry, i) => entry === next[i])) return current
  return { ...current, [sessionId]: next }
}

export function documentLocation(anchor: DocumentAnchor) {
  if (anchor.kind === 'source') return '源码 · 第 ' + anchor.line + ' 行'
  if (anchor.kind === 'web') return '网页预览'
  if (anchor.kind === 'xlsx') return anchor.sheet + ' · ' + anchor.cell
  if (anchor.kind === 'docx') return 'Word · 第 ' + anchor.block + ' 个内容块'
  return (anchor.kind === 'pptx' ? 'PPT' : 'PDF') + ' · 第 ' + anchor.page + ' 页'
}

export function elementLabel(element: ReviewElement) {
  const kind = element.tag === 'button' ? '按钮' : element.tag === 'a' ? '链接'
    : /^h[1-6]$/.test(element.tag) ? '标题' : element.label ? '文字' : '页面元素'
  return element.label ? kind + '「' + element.label + '」' : kind
}

function elementDescription(element: ReviewElement) {
  const tag = element.tag + (element.id ? '#' + element.id : '') +
    (element.className ? '.' + element.className.split(' ').join('.') : '')
  return tag + (element.label ? '「' + element.label + '」' : '')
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
  if (region.element) {
    const element = region.element
    const hints = ['HTML 元素（仅供定位）' + elementDescription(element),
      element.color && '文字颜色 ' + element.color, element.fontSize && '字号 ' + element.fontSize]
    origin = hints.filter(Boolean).join('，') + '。' + origin
  }
  return origin + (region.width
    ? '左上角 ' + start + '，宽高 ' + percent(region.width) + ' × ' + percent(region.height)
    : '位置 ' + start)
}

const singleLine = (value: string) => value.replace(/[\r\n]+/g, ' ')

export function formatReviewMessage(text: string, entries: readonly ReviewCitation[]) {
  if (!entries.length) return text
  const blocks = entries.map(entry => {
    const { file, note, number } = entry
    if (entry.directQuote) {
      return [
        '引用 AI 回复原文：',
        (note.quote ?? '').split(/\r\n?|\n/).map(line => '> ' + line).join('\n'),
      ].join('\n')
    }
    return [
      (file ? '关于「' + singleLine(file.name || '文件') + '」' : '关于 AI 回复') + '的标注 #' + number + '（' + singleLine(note.author) + '，仅供参考）',
      note.region && reviewLocation(note.region),
      note.quote && '选中原文「' + singleLine(note.quote) + '」',
      note.text.split(/\r\n?|\n/).map(line => '> ' + line).join('\n'),
    ].filter(Boolean).join('\n')
  })
  return [text, ...blocks].filter(Boolean).join('\n\n')
}
