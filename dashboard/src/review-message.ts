import type { PlatformApi } from './api'
import { deliveredPreview } from './attachment-preview'
import { encodeFileToBase64, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_MESSAGE_ATTACHMENT_BYTES } from './composer-helpers'
import type { ReviewCitation } from './review-citation'
import { renderReviewSheet } from './review-image-sheet'
import type { MessageAttachment, MessageInput } from './types'

const perSheet = 8

function imageGroups(entries: readonly ReviewCitation[]) {
  const groups = new Map<string, { file: MessageAttachment; includeOriginal: boolean; notes: ReviewCitation[] }>()
  for (const entry of entries) {
    if (!entry.file || deliveredPreview(entry.file) !== 'image') continue
    const group = groups.get(entry.file.assetId) ?? { file: entry.file, includeOriginal: false, notes: [] as ReviewCitation[] }
    // Private screenshots and Preview Sessions become visible to the session only when their original is sent.
    if (entry.includeOriginal) group.includeOriginal = true
    if (entry.note.region && !entry.note.region.model) group.notes.push(entry)
    groups.set(entry.file.assetId, group)
  }
  return groups
}

function unsharedNonImageFiles(entries: readonly ReviewCitation[]) {
  const files = new Map<string, MessageAttachment>()
  for (const entry of entries) {
    if (!entry.file || !entry.includeOriginal || deliveredPreview(entry.file) === 'image') continue
    if (!files.has(entry.file.assetId)) files.set(entry.file.assetId, entry.file)
  }
  return files
}

// A failed message submission can be retried without uploading the same sheets again.
// A draft edit creates a different entries array, and an account change invalidates the cache.
type Prepared = { identity: string; sessionId: string; projectId?: string; files: MessageAttachment[] }
const prepared = new WeakMap<readonly ReviewCitation[], Prepared>()

export async function withReviewImages(api: PlatformApi, sessionId: string, projectId: string | undefined,
  message: MessageInput, entries: readonly ReviewCitation[]): Promise<MessageInput> {
  if (message.text.length > 100_000) throw new Error('标注和正文过长，请分批发送。')
  const groups = imageGroups(entries)
  const nonImageOriginals = unsharedNonImageFiles(entries)
  if (!groups.size && !nonImageOriginals.size) return message
  const original = message.attachments ?? []
  let total = original.length
  for (const [id] of nonImageOriginals) {
    if (!original.some(item => item.assetId === id)) total++
  }
  for (const [id, group] of groups) {
    total += Math.ceil(group.notes.length / perSheet)
    if ((group.includeOriginal || !group.notes.length) && !original.some(item => item.assetId === id)) total++
  }
  if (total > MAX_ATTACHMENTS) throw new Error(`标注图和附件合计超过 ${MAX_ATTACHMENTS} 个，请减少附件或分批发送。`)
  const identity = api.identityKey
  const checkIdentity = () => {
    if (api.identityKey !== identity) throw new Error('账号已更换，请重新打开会话。')
  }
  let cache = prepared.get(entries)
  if (!cache || cache.identity !== identity || cache.sessionId !== sessionId || cache.projectId !== projectId) {
    cache = { identity, sessionId, projectId, files: [] }
    prepared.set(entries, cache)
  }
  const attachments = [...original]
  for (const [id, file] of nonImageOriginals) {
    if (!attachments.some(item => item.assetId === id)) {
      if (!file.size || file.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
        throw new Error('引用的文件大小不符合发送要求。')
      }
      attachments.push({
        assetId: id,
        name: file.name,
        mediaType: file.mediaType,
        size: file.size,
        previewable: file.previewable,
      })
    }
  }
  let page = 0
  for (const [id, { notes: group, file, includeOriginal }] of groups) {
    if ((includeOriginal || !group.length) && !attachments.some(item => item.assetId === id)) {
      const limit = group.length > 0 ? MAX_ATTACHMENT_BYTES : MAX_MESSAGE_ATTACHMENT_BYTES
      if (!file.size || file.size > limit) throw new Error('标注图片大小不符合发送要求，请改用截图。')
      attachments.push({ assetId: id, name: file.name, mediaType: file.mediaType, size: file.size, previewable: true })
    }
    let source: Blob | undefined
    for (let start = 0; start < group.length; start += perSheet) {
      const found = cache.files[page++]
      if (found) {
        attachments.push(found)
        continue
      }
      checkIdentity()
      source ??= await api.reviewContent({ sessionId, assetId: id })
      const blob = await renderReviewSheet(source, group.slice(start, start + perSheet))
      const contentBase64 = await encodeFileToBase64(blob)
      // Leave room for the prefix and extension within the server's 180-byte filename limit.
      const stem = Array.from((file.name || '图片').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\p{Cc}]/gu, '_')).slice(0, 40).join('')
      const name = `标注-${page}-${stem}.${blob.type === 'image/png' ? 'png' : 'jpg'}`
      checkIdentity()
      const asset = await api.uploadAsset({ sessionId, projectId, name, contentBase64 })
      checkIdentity()
      if (asset.sessionId !== sessionId || asset.projectId !== projectId || !asset.previewable || asset.mediaType !== blob.type) {
        throw new Error('标注图与当前会话或文件类型不匹配，未发送。')
      }
      const item = { assetId: asset.id, name: asset.name, mediaType: asset.mediaType, size: asset.size, previewable: true }
      cache.files.push(item)
      attachments.push(item)
    }
  }
  return { ...message, attachments }
}
