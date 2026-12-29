import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { GitBranch, Send, X } from 'lucide-react'
import { extractReferencedCloudSkillIds, extractReferencedSkillIds, summarizeDirectoryLabel } from './composer-helpers'
import { ApiError, sessionAttachmentUrl, type PlatformApi } from './api'
import { branchPositions } from './session-branch'
import { FormField } from './form-controls'
import { HarnessIcon } from './harness-icon'
import { MachineIcon } from './machine-icon'
import type { Machine, MessageAttachment, MessageInput, MessageReference, Session, StartConversationInput, Token, Workspace } from './types'
import { Button, Modal, Notice, PresenceDot, Tooltip } from './ui'
import { errorMessage } from './use-platform'

export type BranchTarget = {
  upToSequence?: number
  previewText?: string
  edit?: { text: string; attachments: MessageAttachment[]; references: MessageReference[]; lookupBefore?: number }
}

export type BranchSessionModalProps = BranchTarget & {
  api?: PlatformApi
  sourceSession: Session
  tokens: readonly Token[]
  available: boolean
  machine?: Machine
  workspace?: Workspace | null
  projectName?: string
  harnessDisplay: string
  selectedModelId?: string
  selectedModelName?: string
  configOptions?: Record<string, string>
  onSubmit: (input: StartConversationInput, message?: MessageInput) => Promise<boolean>
  close: () => void
}

function summarizeReplyPreview(text?: string): string {
  if (!text) return ''
  const firstLine = text.replace(/\r\n/g, '\n').split('\n').map((line) => line.trim()).find(Boolean) ?? ''
  const clean = firstLine.replace(/^[#>*\-\s`]+/, '').trim()
  return clean.length > 72 ? `${clean.slice(0, 72)}…` : clean
}

function branchError(caught: unknown) {
  if (caught instanceof ApiError) {
    switch (caught.code) {
      case 'FORK_UNAVAILABLE': return '原会话暂时无法分支。请在原设备恢复会话，或使用交接。'
      case 'FORK_POINT_UNAVAILABLE': return '无法从这条回复继续，请选择其他已完成的回复。'
      case 'NODE_UPDATE_REQUIRED': return '当前设备的 Node 不支持原生分支，请更新后重试。'
      case 'SESSION_BUSY': return '原会话正在执行任务，请在本轮结束后重试。'
    }
  }
  return errorMessage(caught)
}

export function BranchSessionModal({
  sourceSession,
  api,
  upToSequence: selectedSequence,
  previewText,
  machine,
  workspace,
  projectName,
  harnessDisplay,
  selectedModelId,
  selectedModelName,
  configOptions,
  edit,
  tokens,
  available,
  onSubmit,
  close,
}: BranchSessionModalProps) {
  const before = edit?.lookupBefore
  const [resolved, setResolved] = useState<{ sequence?: number; error?: string }>()
  const upToSequence = selectedSequence ?? resolved?.sequence
  const lookingUp = Boolean(before && !resolved)
  const fresh = Boolean(edit && !upToSequence && !lookingUp && !resolved?.error)
  useEffect(() => {
    if (!before || !api) return
    const request = new AbortController()
    void api.recentEvents(sourceSession.id, before, request.signal).then(page => {
      if (request.signal.aborted) return
      if (!page) throw new Error('当前工作台无法查阅上一轮对话。')
      const { previous } = branchPositions(page.events, sourceSession.id, true)
      setResolved({ sequence: typeof previous === 'number' ? previous : undefined })
    }).catch((cause: unknown) => {
      if (!request.signal.aborted) setResolved({ error: errorMessage(cause) })
    })
    return () => request.abort()
  }, [before, api, sourceSession.id])
  const [prompt, setPrompt] = useState(edit?.text ?? '')
  const [attachments, setAttachments] = useState(edit?.attachments ?? [])
  const [references, setReferences] = useState(edit?.references ?? [])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const promptId = useId()
  const submitLock = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const online = Boolean(machine ? machine.online && !machine.revoked : true)
  const snippet = summarizeReplyPreview(previewText)
  const effectiveModelId = selectedModelId?.trim() || sourceSession.modelId?.trim() || undefined
  const effectiveModelLabel = selectedModelName?.trim() || effectiveModelId
  const normalizedConfigOptions = useMemo(() => {
    const entries = Object.entries(configOptions ?? {}).filter(([, val]) => Boolean(val))
    return entries.length > 0 ? Object.fromEntries(entries) : undefined
  }, [configOptions])
  const canSubmit = !submitting && online && available && !lookingUp && !resolved?.error &&
    (!edit || prompt.trim().length > 0 || attachments.length > 0)
  const startLabel = lookingUp ? '正在查找上一轮…' : resolved?.error ? '位置未确认'
    : edit ? (fresh ? '空白新会话' : '截至上一条回复') : upToSequence ? '截至本条回复' : '当前进度'
  const dialogTitle = edit ? '编辑并重新发送' : upToSequence ? '从本条回复创建分支' : '从当前进度创建分支'
  const submitLabel = edit ? (fresh ? '发送到新会话' : '发送到新分支') : '创建分支会话'

  async function handleSubmit() {
    if (!canSubmit || submitLock.current) return
    submitLock.current = true
    setSubmitting(true)
    setError(null)
    try {
      const trimmedPrompt = prompt.trim()
      const explicitAutoApprove = Boolean(sourceSession.autoApprove)
      const startInput: StartConversationInput = {
        machineId: sourceSession.machineId,
        harnessId: sourceSession.harnessId,
        cwd: sourceSession.cwd,
        ...(sourceSession.workspaceId ? { workspaceId: sourceSession.workspaceId } : {}),
        ...(sourceSession.projectId ? { projectId: sourceSession.projectId } : {}),
        ...(!fresh ? {
          title: `${sourceSession.title} · 分支`,
          handoffFromSessionId: sourceSession.id,
          handoffMode: 'branch' as const,
          ...(upToSequence ? { handoffUpToSequence: upToSequence } : {}),
        } : {}),
        ...(effectiveModelId ? { modelId: effectiveModelId } : {}),
        ...(normalizedConfigOptions ? { configOptions: normalizedConfigOptions } : {}),
        autoApprove: explicitAutoApprove,
      }
      const protocol = machine?.harnesses.find(h => h.id === sourceSession.harnessId)?.protocol
      const skillIds = extractReferencedSkillIds(trimmedPrompt, tokens, protocol)
      const cloudSkillIds = extractReferencedCloudSkillIds(trimmedPrompt, tokens)
      const messagePayload: MessageInput | undefined = trimmedPrompt || attachments.length
        ? {
            text: trimmedPrompt,
            ...(attachments.length ? { attachments } : {}),
            ...(references.length ? { references: references.map(({ kind, id, sublabel }) => ({
              kind, id, ...(kind === 'file' && sublabel === 'dir' ? { sublabel } : {}),
            })) } : {}),
            ...(skillIds.length ? { skillIds } : {}),
            ...(cloudSkillIds.length ? { cloudSkillIds } : {}),
            ...(effectiveModelId ? { modelId: effectiveModelId } : {}),
            ...(normalizedConfigOptions ? { configOptions: normalizedConfigOptions } : {}),
            ...(explicitAutoApprove ? { autoApprove: true } : {}),
          }
        : undefined
      const ok = await onSubmit(startInput, messagePayload)
      if (ok && alive.current) close()
    } catch (caught) {
      if (alive.current) setError(fresh ? errorMessage(caught) : branchError(caught))
    } finally {
      submitLock.current = false
      if (alive.current) setSubmitting(false)
    }
  }

  return (
    <Modal title={dialogTitle} close={close} preventClose={submitting}>
      <form className="dialog-body handoff-form branch-form" onSubmit={(event) => { event.preventDefault(); void handleSubmit() }}>
        {error || resolved?.error ? <Notice tone="error">{error || resolved?.error}</Notice> : null}
        {!online ? (
          <Notice tone="warning">设备当前离线，请在恢复在线后重试。</Notice>
        ) : !available ? (
          <Notice tone="warning">当前会话状态已变更，请关闭后重试。</Notice>
        ) : null}

        <div className="handoff-source-summary">
          <div className="handoff-source-row">
            <span className="handoff-summary-label">{fresh ? '原会话' : '分支起点'}</span>
            <span className="handoff-summary-value">
              <HarnessIcon harness={{ id: sourceSession.harnessId }} size={13} />
              <strong>{sourceSession.title}</strong>
              {projectName ? <span className="muted-tag">{projectName}</span> : null}
              <span className="handoff-cutoff-badge">{startLabel}</span>
            </span>
          </div>
          <div className="handoff-source-row">
            <span className="handoff-summary-label">沿用配置</span>
            <span className="handoff-summary-value">
              <PresenceDot online={online} label={online ? '在线' : '离线'} />
              <MachineIcon os={machine?.os ?? ''} kind={machine?.kind} size={13} />
              <span>{machine?.name ?? sourceSession.machineId}</span>
              <span className="muted-tag">{harnessDisplay}</span>
              {effectiveModelLabel ? <span className="muted-tag">{effectiveModelLabel}</span> : null}
              <Tooltip content={sourceSession.cwd}>
                <span className="handoff-cwd mono">{workspace?.name || summarizeDirectoryLabel(sourceSession.cwd)}</span>
              </Tooltip>
            </span>
          </div>
          {snippet ? (
            <div className="branch-reply-snippet" aria-label="截断回复摘要">
              {snippet}
            </div>
          ) : null}
        </div>

        {!lookingUp && !resolved?.error && <p className="field-hint">
          {fresh
            ? '将在空白新会话发送，不继承原对话上下文。'
            : edit ? '新分支保留这条消息之前的上下文，原对话保持不变。' : '新分支继承原对话上下文，两边可分别继续。'}
          共用当前工作区，文件不会回退。
        </p>}
        <FormField
          label={edit ? '修改消息' : '新支线首句'}
          htmlFor={promptId}
          hint={edit ? undefined : '留空即可打开分支，稍后再发送消息。'}
        >
          <textarea
            id={promptId}
            autoFocus
            rows={edit ? 6 : 3}
            placeholder={edit ? '输入消息…' : '可选，输入新支线首句…'}
            value={prompt}
            disabled={submitting}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </FormField>

        {attachments.length || references.length ? (
          <div className="message-ref-chips" aria-label="随消息发送">
            {attachments.map(file => (
              <button key={file.assetId} className="message-ref-chip" type="button"
                disabled={submitting} aria-label={`移除附件 ${file.name || file.assetId}`}
                onClick={() => setAttachments(list => list.filter(f => f !== file))}>
                {api && file.previewable && file.mediaType?.startsWith('image/') ? (
                  <img alt="" width={22} height={22} src={sessionAttachmentUrl(api.origin, sourceSession.id, file.assetId, true)} />
                ) : null}
                <span>{file.name || file.assetId}</span><X size={12} />
              </button>
            ))}
            {references.map(ref => (
              <button key={`${ref.kind}:${ref.id}`} className="message-ref-chip" type="button"
                disabled={submitting} aria-label={`移除引用 ${ref.label || ref.id}`}
                onClick={() => setReferences(list => list.filter(r => r !== ref))}>
                <span>@{ref.label || ref.id}</span><X size={12} />
              </button>
            ))}
          </div>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" type="button" disabled={submitting} onClick={close}>取消</Button>
          <Button type="submit" variant="primary" disabled={!canSubmit}>
            {edit ? <Send size={14} /> : <GitBranch size={14} />}
            {submitting ? '正在创建…' : submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
