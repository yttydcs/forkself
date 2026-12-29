import { deliveredPreview } from './attachment-preview'
import { createContractValidators, isValidRfc3339Timestamp } from './shared/contract-validators'
import type { MessageAttachment } from './types'

export type ReviewOwner = { sessionId: string; assetId: string }
export type ReviewGuest = { token: string; clientId: string }
export type ReviewTarget = ReviewOwner | ReviewGuest
export type ReviewModelAnchor = { point: [number, number, number]; yaw: number; pitch: number; zoom: number }
export type DocumentAnchor =
  | { kind: 'source'; line: number; excerpt?: string }
  | { kind: 'web'; viewport: { width: number; height: number; scrollX: number; scrollY: number } }
  | { kind: 'pdf' | 'pptx'; page: number }
  | { kind: 'xlsx'; sheet: string; cell: string; excerpt?: string }
  | { kind: 'docx'; block: number; excerpt?: string }
export type ReviewElement = {
  tag: string; label?: string; id?: string; className?: string; color?: string; fontSize?: string
}
export type ReviewRegion = {
  x: number; y: number; width: number; height: number
  model?: ReviewModelAnchor; document?: DocumentAnchor; element?: ReviewElement
}
export type ReviewNoteInput = { text: string; region?: ReviewRegion; quote?: string; author?: string }
export type ReviewNote = ReviewNoteInput & { id: string; author: string; createdAt: string; resolved: boolean; canEdit?: boolean }
export type ReviewPermission = 'view' | 'comment'
export type ReviewScope = 'public' | 'project'
export type ReviewInviteInput = {
  scope: ReviewScope
  audience?: 'all' | 'members'
  memberIds?: string[]
  permission: ReviewPermission
  contentMode: 'live' | 'snapshot'
  expiresInHours: 0 | 1 | 24 | 168 | 720
  maxViews?: number
}
export type ReviewInvite = Omit<ReviewInviteInput, 'expiresInHours'> & {
  id: string
  audience: 'all' | 'members'
  memberIds: string[]
  viewCount: number
  expiresAt?: string
}
export type ReviewData = { file: MessageAttachment; notes: ReviewNote[]; invites: ReviewInvite[]; permission?: ReviewPermission }

export class ReviewContractError extends Error {}

const { asArray, asBoolean, asIdentifier, asNumber, asObject, asOneOf, asOptionalString, asSafeInteger, asString } =
  createContractValidators(message => new ReviewContractError(message))

function timestamp(value: unknown) {
  const time = asString(value, '标注时间')
  if (!isValidRfc3339Timestamp(time)) throw new ReviewContractError('标注时间无效。')
  return time
}

function reviewPermission(value: unknown): ReviewPermission {
  return asOneOf(value, ['view', 'comment'], '标注权限')
}

export function reviewToken(value: unknown) {
  const token = asString(value, '标注邀请')
  if (!/^ar[vp]tok_[a-zA-Z0-9_-]{32}$/.test(token)) throw new ReviewContractError('标注邀请无效。')
  return token
}

export function reviewClientId(value: unknown) {
  const id = asString(value, '标注访问 ID')
  if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(id)) {
    throw new ReviewContractError('标注访问 ID 无效。')
  }
  return id
}

export function reviewId(value: unknown) {
  const id = asString(value, '标注资源 ID')
  if (id === '.' || id === '..' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(id)) throw new ReviewContractError('标注资源 ID 无效。')
  return id
}

function parseModelAnchor(value: unknown): ReviewModelAnchor {
  const data = asObject(value, '模型标注')
  const point = asArray(data.point, '模型坐标').map(n => asNumber(n, '模型坐标'))
  const yaw = asNumber(data.yaw, '水平角度')
  const pitch = asNumber(data.pitch, '俯仰角度')
  const zoom = asNumber(data.zoom, '缩放比例')
  if (point.length !== 3 || point.some(n => Math.abs(n) > 1.001) ||
    Math.abs(yaw) > Math.PI || Math.abs(pitch) > Math.PI / 2 || zoom < 0.25 || zoom > 8) {
    throw new ReviewContractError('模型坐标或视角超出范围。')
  }
  return { point: [point[0], point[1], point[2]], yaw, pitch, zoom }
}

function parseDocumentAnchor(value: unknown): DocumentAnchor {
  const data = asObject(value, '文档标注')
  const kind = asOneOf(data.kind, ['pdf', 'pptx', 'xlsx', 'docx', 'source', 'web'] as const, '文档类型')
  if (kind === 'web') {
    const view = asObject(data.viewport, '网页视图')
    return { kind, viewport: {
      width: asSafeInteger(view.width, '视图宽度', 1, 16384), height: asSafeInteger(view.height, '视图高度', 1, 16384),
      scrollX: asSafeInteger(view.scrollX, '水平位置', 0, 100_000_000), scrollY: asSafeInteger(view.scrollY, '垂直位置', 0, 100_000_000),
    } }
  }
  if (kind === 'pdf' || kind === 'pptx') return { kind, page: asSafeInteger(data.page, '页码', 1, 1_000_000) }
  const excerpt = asOptionalString(data.excerpt, '标注摘录')
  if (excerpt && (/\p{Cc}/u.test(excerpt) || Array.from(excerpt).length > 240)) throw new ReviewContractError('标注摘录无效。')
  const extra = excerpt ? { excerpt } : {}
  if (kind === 'source') return { kind, line: asSafeInteger(data.line, '源码行号', 1, (1 << 20) + 1), ...extra }
  if (kind === 'docx') return { kind, block: asSafeInteger(data.block, '内容块', 1, 1_000_000), ...extra }
  const sheet = asString(data.sheet, '工作表')
  const cell = asString(data.cell, '单元格')
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(cell)
  if (!sheet.trim() || /\p{Cc}/u.test(sheet) || Array.from(sheet).length > 64 || !match ||
    (match[1].length === 3 && match[1] > 'XFD') || Number(match[2]) > 1_048_576) {
    throw new ReviewContractError('工作表或单元格无效。')
  }
  return { kind, sheet, cell, ...extra }
}

const elementKeys = new Set(['tag', 'label', 'id', 'className', 'color', 'fontSize'])
const cssIdentifier = /^[A-Za-z_][A-Za-z0-9_-]{0,47}$/

export function parseReviewElement(value: unknown): ReviewElement {
  const data = asObject(value, '标注元素')
  if (Object.keys(data).some(key => !elementKeys.has(key))) throw new ReviewContractError('标注元素包含不支持的属性。')
  const tag = asString(data.tag, '元素标签')
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(tag)) throw new ReviewContractError('元素标签无效。')
  const element: ReviewElement = { tag }
  for (const key of ['label', 'id', 'className', 'color', 'fontSize'] as const) {
    if (data[key] !== undefined) element[key] = asString(data[key], '元素属性')
  }
  const { label, id, className, color, fontSize } = element
  if (label !== undefined && (!label.trim() || label.length > 160 || Array.from(label).length > 80 ||
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(label))) {
    throw new ReviewContractError('元素描述须为 1 至 80 字的单行文本。')
  }
  if (id !== undefined && !cssIdentifier.test(id)) throw new ReviewContractError('元素 ID 无效。')
  if (className !== undefined) {
    const names = className.split(' ', 4)
    if (names.length > 3 || names.some(name => !cssIdentifier.test(name))) throw new ReviewContractError('元素类名无效。')
  }
  if (color !== undefined && !/^#[a-fA-F0-9]{6}$/.test(color)) throw new ReviewContractError('元素颜色无效。')
  if (fontSize !== undefined) {
    const size = Number.parseFloat(fontSize)
    if (!/^(0|[1-9][0-9]{0,3})(\.[0-9]{1,4})?px$/.test(fontSize) || size <= 0 || size > 1024) {
      throw new ReviewContractError('元素字号无效。')
    }
  }
  return element
}

function parseRegion(value: unknown): ReviewRegion {
  const data = asObject(value, '标注位置')
  const x = asNumber(data.x, '横坐标')
  const y = asNumber(data.y, '纵坐标')
  const width = asNumber(data.width, '宽度')
  const height = asNumber(data.height, '高度')
  if (x < 0 || y < 0 || width < 0 || height < 0 || x + width > 1 || y + height > 1 || (width === 0) !== (height === 0)) {
    throw new ReviewContractError('标注位置超出图片或选区不完整。')
  }
  if (data.element !== undefined) {
    if (!width || !height || data.document !== undefined || data.model !== undefined) {
      throw new ReviewContractError('元素标注只能附在截图选框上。')
    }
    return { x, y, width, height, element: parseReviewElement(data.element) }
  }
  if (data.document !== undefined) {
    const document = parseDocumentAnchor(data.document)
    if (data.model !== undefined || (width && (document.kind === 'xlsx' || document.kind === 'docx' || document.kind === 'source'))) {
      throw new ReviewContractError('文档标注位置无效。')
    }
    return { x, y, width, height, document }
  }
  if (data.model !== undefined) {
    if (width || height) throw new ReviewContractError('模型标注只支持表面定位。')
    return { x, y, width, height, model: parseModelAnchor(data.model) }
  }
  return { x, y, width, height }
}

export function reviewNoteText(value: unknown) {
  const text = asIdentifier(value, '标注内容')
  if (text.includes('\0')) throw new ReviewContractError('标注内容包含无效字符。')
  if (Array.from(text).length > 2000) throw new ReviewContractError('标注内容最多 2000 字。')
  return text
}

function noteBody(data: Record<string, unknown>) {
  const text = reviewNoteText(data.text)
  const quote = asOptionalString(data.quote, '标注引用')
  if (quote && data.region != null) throw new ReviewContractError('请选择位置或原文引用其中一种。')
  if (quote?.includes('\0')) throw new ReviewContractError('标注引用包含无效字符。')
  if (quote && Array.from(quote).length > 500) throw new ReviewContractError('引用内容最多 500 字。')
  return { text, ...(quote ? { quote } : {}), ...(data.region == null ? {} : { region: parseRegion(data.region) }) }
}

export function reviewNoteInput(input: ReviewNoteInput, guest: boolean): ReviewNoteInput {
  const data = asObject(input, '标注')
  const body = noteBody(data)
  if (!guest) return body
  const author = asIdentifier(data.author, '访客名称')
  if (Array.from(author).length > 40 || /\p{Cc}/u.test(author)) {
    throw new ReviewContractError('访客名称最多 40 字，不能包含控制字符。')
  }
  return { ...body, author }
}

export function parseReviewNote(value: unknown): ReviewNote {
  const data = asObject(value, '标注')
  return {
    ...noteBody(data), id: reviewId(data.id), author: asIdentifier(data.author, '标注人'),
    createdAt: timestamp(data.createdAt), resolved: asBoolean(data.resolved, '标注处理状态'),
    ...(data.canEdit !== undefined && { canEdit: asBoolean(data.canEdit, '标注编辑权限') }),
  }
}

function reviewPolicy(data: Record<string, unknown>) {
  const scope = asOneOf(data.scope, ['public', 'project'], '分享范围')
  const audience = asOneOf(data.audience, ['all', 'members'], '可访问成员')
  const contentMode = asOneOf(data.contentMode, ['live', 'snapshot'], '标注同步方式')
  const permission = reviewPermission(data.permission)
  const memberIds = asArray(data.memberIds, '指定成员').map(reviewId)
  if (audience === 'members') {
    if (scope !== 'project' || !memberIds.length || memberIds.length > 256 || new Set(memberIds).size !== memberIds.length) {
      throw new ReviewContractError('请选择 1 至 256 名不重复的项目成员。')
    }
  } else if (memberIds.length) throw new ReviewContractError('仅指定成员分享可以设置成员名单。')
  if (contentMode === 'snapshot' && permission !== 'view') throw new ReviewContractError('快照仅允许查看。')
  const maxViews = data.maxViews === undefined ? undefined : asSafeInteger(data.maxViews, '阅读次数上限', 1, 1_000_000)
  return { scope, audience, memberIds, permission, contentMode, ...(maxViews !== undefined && { maxViews }) }
}

export function reviewInviteInput(input: ReviewInviteInput) {
  const data = asObject(input, '标注分享设置')
  const { expiresInHours } = input
  if (![0, 1, 24, 168, 720].includes(expiresInHours)) throw new ReviewContractError('标注链接有效期无效。')
  const policy = reviewPolicy({
    ...data,
    audience: data.audience === undefined ? 'all' : data.audience,
    memberIds: data.memberIds === undefined ? [] : data.memberIds,
  })
  return { ...policy, expiresInHours }
}

export function parseReviewInvite(value: unknown): ReviewInvite {
  const data = asObject(value, '标注邀请')
  const policy = reviewPolicy(data)
  return {
    ...policy, id: reviewId(data.id),
    viewCount: asSafeInteger(data.viewCount, '阅读次数', 0, policy.maxViews),
    ...(data.expiresAt === undefined ? {} : { expiresAt: timestamp(data.expiresAt) }),
  }
}

export function parseCreatedReviewInvite(value: unknown, input: ReturnType<typeof reviewInviteInput>) {
  const data = asObject(value, '标注邀请响应')
  const invite = parseReviewInvite(data.invite)
  const token = reviewToken(data.token)
  const members = new Set(invite.memberIds)
  if (token.startsWith('arptok_') !== (input.scope === 'project') || invite.scope !== input.scope ||
    invite.permission !== input.permission || invite.contentMode !== input.contentMode || invite.audience !== input.audience ||
    invite.maxViews !== input.maxViews || Boolean(invite.expiresAt) !== (input.expiresInHours !== 0) ||
    input.memberIds.length !== members.size || input.memberIds.some(id => !members.has(id))) {
    throw new ReviewContractError('标注邀请范围或权限与请求不一致。')
  }
  return { invite, token }
}

export function parseAttachmentReview(
  value: unknown, target: ReviewTarget, parseFile: (value: unknown) => MessageAttachment,
): ReviewData {
  const data = asObject(value, '文件标注')
  const file = parseFile(data.file)
  reviewId(file.assetId)
  if (file.size == null || !Number.isSafeInteger(file.size) || file.size < 0) throw new ReviewContractError('标注文件大小无效。')
  const notes = asArray(data.notes, '标注').map(parseReviewNote)
  if (notes.some(note => note.region?.element) && deliveredPreview(file) !== 'image') {
    throw new ReviewContractError('文件不支持截图元素标注。')
  }
  if (new Set(notes.map(item => item.id)).size !== notes.length) throw new ReviewContractError('返回了重复的标注。')
  if ('token' in target) return { file, notes, invites: [], permission: reviewPermission(data.permission) }
  if (file.assetId !== target.assetId) throw new ReviewContractError('标注文件与请求不一致。')
  return { file, notes, invites: asArray(data.invites, '标注邀请').map(parseReviewInvite) }
}
