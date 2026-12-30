import { isValidPreviewSessionId } from './preview-session-contract'
import { parseRemoteResource } from './remote-navigation'
export const WORKSPACE_DRAG_MIME = 'application/x-forkself-workspace-drag+json'

export type WorkspaceDragSource =
  | { kind: 'rail-session'; sessionId: string }
  | { kind: 'rail-preview'; previewSessionId: string }
  | { kind: 'rail-resource'; resource: import('./workspace-state').RemoteResource }
  | { kind: 'pane'; tabId: string; paneId: string }
  | { kind: 'tab'; tabId: string }

export type WorkspaceDragEnvelope = {
  version: 1
  instanceId: string
  accountScope: string
  source: WorkspaceDragSource
}

export function createRandomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
}

export function isSafePlatformId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || value.trim() !== value) {
    return false
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f || /\s/.test(value[i])) return false
  }
  return true
}

export function buildAccountViewScope(origin: string, userId: string | undefined, isLegacy: boolean): string | null {
  if (isLegacy || !isSafePlatformId(userId) || !origin) return null
  return `${origin}::${userId}`
}

export function serializeWorkspaceDrag(envelope: WorkspaceDragEnvelope): string {
  return JSON.stringify(envelope)
}

export function hasWorkspaceDragType(dataTransfer: Pick<DataTransfer, 'types'> | null | undefined): boolean {
  if (!dataTransfer?.types) return false
  return Array.from(dataTransfer.types).includes(WORKSPACE_DRAG_MIME)
}

export function hasNonTextDropPayload(dataTransfer: Pick<DataTransfer, 'types' | 'files'> | null | undefined): boolean {
  if (!dataTransfer) return false
  if ((dataTransfer.files?.length ?? 0) > 0) return true
  const types = Array.from(dataTransfer.types ?? [])
  return types.includes(WORKSPACE_DRAG_MIME) || types.includes('Files') || types.includes('text/uri-list')
}

export function parseAndValidateWorkspaceDrag(
  raw: string,
  expectedInstanceId: string,
  expectedAccountScope: string,
): { ok: true; source: WorkspaceDragSource } | { ok: false; reason: string } {
  if (!raw || raw.length > 4096) return { ok: false, reason: '无效的拖放载荷。' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: '拖放数据格式不受支持。' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: '拖放数据无效。' }
  }
  const envelope = parsed as Record<string, unknown>
  if (envelope.version !== 1) {
    return { ok: false, reason: '拖放协议版本不受支持。' }
  }
  if (typeof envelope.accountScope !== 'string' || envelope.accountScope !== expectedAccountScope) {
    return { ok: false, reason: '无法拖入其他账户的工作区视图。' }
  }
  if (typeof envelope.instanceId !== 'string' || envelope.instanceId !== expectedInstanceId) {
    return { ok: false, reason: '仅支持当前页面内的工作区视图拖放；跨窗口请使用「在独立窗口打开」或导航打开。' }
  }
  const source = envelope.source
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return { ok: false, reason: '拖放来源无效。' }
  }
  const record = source as Record<string, unknown>
  if (record.kind === 'rail-resource') {
    try { return { ok: true, source: { kind: 'rail-resource', resource: parseRemoteResource(record.resource) } } } catch { return { ok: false, reason: '远程资源拖放载荷无效。' } }
  }
  if (record.kind === 'rail-session' && isSafePlatformId(record.sessionId)) {
    return { ok: true, source: { kind: 'rail-session', sessionId: record.sessionId } }
  }
  if (record.kind === 'rail-preview' && isValidPreviewSessionId(record.previewSessionId)) {
    return { ok: true, source: { kind: 'rail-preview', previewSessionId: record.previewSessionId } }
  }
  if (record.kind === 'pane' && isSafePlatformId(record.tabId) && isSafePlatformId(record.paneId)) {
    return { ok: true, source: { kind: 'pane', tabId: record.tabId, paneId: record.paneId } }
  }
  if (record.kind === 'tab' && isSafePlatformId(record.tabId)) {
    return { ok: true, source: { kind: 'tab', tabId: record.tabId } }
  }
  return { ok: false, reason: '拖放目标缺少有效的工作区标识。' }
}

export type ParsedPopoutLaunch =
  | { mode: 'none' }
  | { mode: 'invalid' }
  | { mode: 'workspace'; sessionId: string }
  | { mode: 'session'; sessionId: string; launchId?: string }

export function buildPopoutSessionUrl(currentHref: string, sessionId: string, launchId: string): string {
  const url = new URL(currentHref)
  url.search = ''
  url.hash = ''
  url.searchParams.set('popout', 'session')
  url.searchParams.set('session', sessionId)
  url.searchParams.set('launch', launchId)
  return url.toString()
}

export function parsePopoutLaunchParams(search: string): ParsedPopoutLaunch {
  const params = new URLSearchParams(search)
  if (params.get('view') === 'session') {
    const sessionId = params.get('session')
    return isSafePlatformId(sessionId) ? { mode: 'workspace', sessionId } : { mode: 'invalid' }
  }
  if (!params.has('popout')) return { mode: 'none' }
  if (params.get('popout') !== 'session') return { mode: 'invalid' }
  const sessionId = params.get('session') ?? ''
  if (!isSafePlatformId(sessionId)) return { mode: 'invalid' }
  const rawLaunch = params.get('launch')
  const launchId = rawLaunch && isSafePlatformId(rawLaunch) ? rawLaunch : undefined
  return { mode: 'session', sessionId, ...(launchId ? { launchId } : {}) }
}

export type WindowSyncMessage =
  | {
      version: 1
      type: 'child-ready'
      origin: string
      accountId: string
      senderWindowId: string
      launchId?: string
      sessionId: string
      hasDirtyDraft: boolean
    }
  | {
      version: 1
      type: 'ping-views'
      origin: string
      accountId: string
      senderWindowId: string
    }
  | {
      version: 1
      type: 'view-state'
      origin: string
      accountId: string
      senderWindowId: string
      sessionId: string
      hasDirtyDraft: boolean
    }
  | {
      version: 1
      type: 'view-closed'
      origin: string
      accountId: string
      senderWindowId: string
      sessionId: string
    }
  | {
      version: 1
      type: 'request-focus'
      origin: string
      accountId: string
      senderWindowId: string
      targetWindowId: string
      sessionId: string
    }
  | {
      version: 1
      type: 'focus-ack'
      origin: string
      accountId: string
      senderWindowId: string
      targetWindowId: string
      sessionId: string
      focused: boolean
    }
  | {
      version: 1
      type: 'request-close'
      origin: string
      accountId: string
      senderWindowId: string
      targetWindowId: string
      sessionId: string
    }
  | {
      version: 1
      type: 'close-result'
      origin: string
      accountId: string
      senderWindowId: string
      targetWindowId: string
      sessionId: string
      outcome: 'closed' | 'dirty_blocked' | 'manual_close_needed'
    }

export function validateWindowSyncMessage(
  raw: unknown,
  expectedOrigin: string,
  expectedAccountId: string,
  selfWindowId: string,
): WindowSyncMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const data = raw as Record<string, unknown>
  if (data.version !== 1) return null
  if (data.origin !== expectedOrigin || data.accountId !== expectedAccountId) return null
  if (!isSafePlatformId(data.senderWindowId) || data.senderWindowId === selfWindowId) return null

  switch (data.type) {
    case 'ping-views':
      return {
        version: 1,
        type: 'ping-views',
        origin: expectedOrigin,
        accountId: expectedAccountId,
        senderWindowId: data.senderWindowId,
      }
    case 'child-ready':
      if (!isSafePlatformId(data.sessionId) || typeof data.hasDirtyDraft !== 'boolean') return null
      if (data.launchId !== undefined && !isSafePlatformId(data.launchId)) return null
      return {
        version: 1,
        type: 'child-ready',
        origin: expectedOrigin,
        accountId: expectedAccountId,
        senderWindowId: data.senderWindowId,
        ...(data.launchId ? { launchId: data.launchId } : {}),
        sessionId: data.sessionId,
        hasDirtyDraft: data.hasDirtyDraft,
      }
    case 'view-state':
      if (!isSafePlatformId(data.sessionId) || typeof data.hasDirtyDraft !== 'boolean') return null
      return {
        version: 1,
        type: 'view-state',
        origin: expectedOrigin,
        accountId: expectedAccountId,
        senderWindowId: data.senderWindowId,
        sessionId: data.sessionId,
        hasDirtyDraft: data.hasDirtyDraft,
      }
    case 'view-closed':
      if (!isSafePlatformId(data.sessionId)) return null
      return {
        version: 1,
        type: 'view-closed',
        origin: expectedOrigin,
        accountId: expectedAccountId,
        senderWindowId: data.senderWindowId,
        sessionId: data.sessionId,
      }
    case 'request-focus':
    case 'request-close':
      if (!isSafePlatformId(data.targetWindowId) || !isSafePlatformId(data.sessionId)) return null
      return {
        version: 1,
        type: data.type,
        origin: expectedOrigin,
        accountId: expectedAccountId,
        senderWindowId: data.senderWindowId,
        targetWindowId: data.targetWindowId,
        sessionId: data.sessionId,
      }
    case 'focus-ack':
      if (!isSafePlatformId(data.targetWindowId) || !isSafePlatformId(data.sessionId) || typeof data.focused !== 'boolean') return null
      return {
        version: 1,
        type: 'focus-ack',
        origin: expectedOrigin,
        accountId: expectedAccountId,
        senderWindowId: data.senderWindowId,
        targetWindowId: data.targetWindowId,
        sessionId: data.sessionId,
        focused: data.focused,
      }
    case 'close-result':
      if (
        !isSafePlatformId(data.targetWindowId) ||
        !isSafePlatformId(data.sessionId) ||
        (data.outcome !== 'closed' && data.outcome !== 'dirty_blocked' && data.outcome !== 'manual_close_needed')
      ) {
        return null
      }
      return {
        version: 1,
        type: 'close-result',
        origin: expectedOrigin,
        accountId: expectedAccountId,
        senderWindowId: data.senderWindowId,
        targetWindowId: data.targetWindowId,
        sessionId: data.sessionId,
        outcome: data.outcome,
      }
    default:
      return null
  }
}

export type WindowChannelHandle = {
  available: boolean
  send: (message: WindowSyncMessage) => boolean
  close: () => void
}

export function openAccountWindowChannel(
  origin: string,
  accountId: string,
  selfWindowId: string,
  onMessage: (message: WindowSyncMessage) => void,
): WindowChannelHandle {
  if (typeof BroadcastChannel === 'undefined') {
    return { available: false, send: () => false, close: () => {} }
  }
  const channelName = `forkself:workspace-views:v1:${origin}::${accountId}`
  let channel: BroadcastChannel
  try {
    channel = new BroadcastChannel(channelName)
  } catch {
    return { available: false, send: () => false, close: () => {} }
  }
  let closed = false
  const listener = (event: MessageEvent) => {
    if (closed) return
    const valid = validateWindowSyncMessage(event.data, origin, accountId, selfWindowId)
    if (valid) onMessage(valid)
  }
  channel.addEventListener('message', listener)
  return {
    available: true,
    send: (message) => {
      if (closed) return false
      try {
        channel.postMessage(message)
        return true
      } catch {
        return false
      }
    },
    close: () => {
      if (closed) return
      closed = true
      channel.removeEventListener('message', listener)
      try {
        channel.close()
      } catch {
        // Ignore close errors.
      }
    },
  }
}
