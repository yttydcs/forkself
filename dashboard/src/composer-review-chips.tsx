import { useState } from 'react'
import { AtSign, ExternalLink, X } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover'
import { deliveredPreview } from './attachment-preview'
import { reviewLocation, type ComposerReview, type ReviewCitation } from './review-citation'
import { Button } from './ui'
import './composer-review-chips.css'

type Props = ComposerReview & { disabled: boolean }

export function ComposerReviewChips({ entries, ...actions }: Props) {
  if (!entries.length) return null
  return <div className="composer-review-chips" role="group" aria-label="已引用的标注">
    {entries.map(entry => <ReviewChip key={entry.note.id} entry={entry} {...actions} />)}
  </div>
}

function summarizeQuote(quote?: string) {
  const clean = (quote ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return 'AI 回复'
  const chars = Array.from(clean)
  return chars.length > 18 ? `「${chars.slice(0, 18).join('')}…」` : `「${clean}」`
}

function ReviewChip({ entry, disabled, onRemove, onOpen, onOpenReply }: Omit<Props, 'entries'> & { entry: ReviewCitation }) {
  const { number, file, note } = entry
  const [open, setOpen] = useState(false)
  const isDirectQuote = Boolean(entry.directQuote)
  const name = isDirectQuote ? summarizeQuote(note.quote) : (file ? file.name || '文件' : 'AI 回复')
  const badge = isDirectQuote ? '引用' : `标注 #${number}`
  const label = `${badge}，${isDirectQuote ? 'AI 回复' : name}`
  return <div className="composer-review-chip">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger type="button" className="composer-review-trigger" aria-label={'查看' + label} disabled={disabled}>
        <AtSign size={13} aria-hidden />
        <span>{badge}</span>
        <bdi>{name}</bdi>
      </PopoverTrigger>
      <PopoverContent className="composer-review-detail" aria-label={label} side="top" collisionPadding={10}>
        <div className="composer-review-byline">
          <strong>{badge}</strong>
          <bdi>{isDirectQuote ? 'AI 回复原文' : note.author}</bdi>
        </div>
        {!isDirectQuote && <bdi className="composer-review-file">{name}</bdi>}
        {file && deliveredPreview(file) === 'image' && <div className="composer-review-file">
          {note.region ? '发送时附上标记全图和局部图' : '发送时附上整张图片'}
        </div>}
        {note.quote && <blockquote>{note.quote}</blockquote>}
        {(note.region?.document || note.region?.element) && <blockquote>{reviewLocation(note.region)}</blockquote>}
        {!isDirectQuote && note.text && <p>{note.text}</p>}
        {!entry.file && onOpenReply && <Button variant="quiet" size="sm" disabled={disabled} onClick={() => {
          setOpen(false)
          onOpenReply(entry.note.sequence)
        }}><ExternalLink size={13} aria-hidden />定位原回复</Button>}
        {file && onOpen && <Button variant="quiet" size="sm" disabled={disabled} onClick={() => {
          setOpen(false)
          onOpen(file)
        }}><ExternalLink size={13} aria-hidden />打开原文件</Button>}
      </PopoverContent>
    </Popover>
    <button type="button" className="composer-review-remove" aria-label={'移除' + label}
      disabled={disabled} onClick={() => onRemove(entry)}>
      <X size={13} aria-hidden />
    </button>
  </div>
}
