import { parseReviewNote, ReviewContractError, reviewNoteInput, type ReviewNote } from './attachment-review-contract'
import { createContractValidators } from './shared/contract-validators'

export type ReplyReviewNote = ReviewNote & { sequence: number }
export type ReplyNoteInput = { quote: string; text: string }

const { asArray, asObject, asSafeInteger } = createContractValidators(message => new ReviewContractError(message))

export function replySequence(value: unknown) {
  return asSafeInteger(value, '回复序号', 1)
}

export function replyNoteInput(input: ReplyNoteInput): ReplyNoteInput {
  const { text, quote } = reviewNoteInput(input, false)
  if (!quote?.trim()) throw new ReviewContractError('请选择要标注的回复原文。')
  return { text, quote }
}

function parseReplyNote(value: unknown): ReplyReviewNote {
  const data = asObject(value, '回复标注')
  const note = parseReviewNote(data)
  if (!note.quote?.trim()) throw new ReviewContractError('回复标注缺少原文。')
  return { ...note, sequence: replySequence(data.sequence) }
}

export function parseReplyNotes(value: unknown): ReplyReviewNote[] {
  const data = asObject(value, '回复标注列表')
  const notes = asArray(data.notes, '回复标注').map(parseReplyNote)
  if (new Set(notes.map(item => item.id)).size !== notes.length) throw new ReviewContractError('返回了重复的回复标注。')
  return notes
}

export function parseReplyNoteResult(value: unknown, expected: {
  sequence: number; id?: string; quote?: string; text?: string; resolved?: boolean
}): ReplyReviewNote {
  const note = parseReplyNote(asObject(value, '回复标注响应').note)
  for (const key of ['sequence', 'id', 'quote', 'text', 'resolved'] as const) {
    if (expected[key] !== undefined && note[key] !== expected[key]) {
      throw new ReviewContractError('回复标注结果与请求不一致。')
    }
  }
  return note
}
