import { memo, useEffect, useId, useState } from 'react'
import { Plus, Save, Tag, X } from 'lucide-react'
import type { PlatformApi } from '@/api'
import { Input, UIButton } from '@/components/ui'
import { useToast } from '@/toast'
import type { Machine } from '@/types'
import { Notice } from '@/ui'
import { errorMessage } from '@/use-platform'
import './automation-workbench.css'

export type MachineCaseLabelsSectionProps = {
  api?: PlatformApi
  machine: Machine
  canEdit: boolean
  onUpdated?: (machine: Machine) => void
}

const LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

export const MachineCaseLabelsSection = memo(function MachineCaseLabelsSection({
  api,
  machine,
  canEdit,
  onUpdated,
}: MachineCaseLabelsSectionProps) {
  const toast = useToast()
  const inputId = useId()
  const savedLabels = machine.caseLabels ?? []
  const savedKey = savedLabels.join('\u0000')
  const [labels, setLabels] = useState<string[]>(savedLabels)
  const [draftInput, setDraftInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLabels(machine.caseLabels ?? [])
    setDraftInput('')
    setError(null)
  }, [machine.id, machine.metadataVersion, savedKey])

  const dirty = labels.join('\u0000') !== savedKey

  function addLabel() {
    const trimmed = draftInput.trim()
    if (!trimmed) return
    if (!LABEL_PATTERN.test(trimmed)) {
      setError('调度标签仅支持字母、数字及 . _ -，且须以字母或数字开头。')
      return
    }
    if (labels.includes(trimmed)) {
      setDraftInput('')
      return
    }
    if (labels.length >= 32) {
      setError('单台机器最多配置 32 个调度标签。')
      return
    }
    setLabels((prev) => [...prev, trimmed])
    setDraftInput('')
    setError(null)
  }

  async function saveLabels() {
    if (!api || !canEdit || saving || !dirty) return
    setSaving(true)
    setError(null)
    try {
      const updated = await api.updateMachineCaseLabels(machine.id, {
        expectedVersion: machine.metadataVersion ?? 0,
        caseLabels: labels,
      })
      onUpdated?.(updated)
      toast.success('已更新机器调度标签')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="machine-section" aria-label="调度标签">
      <div className="machine-section-head">
        <h3>
          <Tag size={14} aria-hidden="true" />
          <span>自动化调度标签</span>
        </h3>
        {canEdit && dirty ? (
          <UIButton type="button" variant="default" size="sm" disabled={saving} onClick={() => void saveLabels()}>
            <Save size={13} />
            {saving ? '保存中…' : '保存标签'}
          </UIButton>
        ) : null}
      </div>
      <div className="machine-card-panel">
        <div className="grid gap-3">
          {error ? <Notice tone="error">{error}</Notice> : null}
          {labels.length > 0 ? (
            <div className="automation-label-chips" role="list" aria-label="已配置调度标签">
              {labels.map((label) => (
                <span key={label} role="listitem" className="automation-label-chip mono">
                  <span>{label}</span>
                  {canEdit ? (
                    <button
                      type="button"
                      aria-label={`移除标签 ${label}`}
                      disabled={saving}
                      onClick={() => setLabels((prev) => prev.filter((item) => item !== label))}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          ) : (
            <p className="muted-note">
              {canEdit ? '尚未配置调度标签。添加标签后，自动化协议可按标签精准调度到此机器。' : '未配置调度标签'}
            </p>
          )}
          {canEdit && api ? (
            <div className="flex items-center gap-2">
              <Input
                id={inputId}
                aria-label="新增调度标签"
                className="mono"
                placeholder="输入标签名，如 gpu-a100 或 prod-verify"
                value={draftInput}
                disabled={saving}
                onChange={(event) => {
                  setDraftInput(event.target.value)
                  setError(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addLabel()
                  }
                }}
              />
              <UIButton type="button" variant="outline" size="sm" disabled={saving || !draftInput.trim()} onClick={addLabel}>
                <Plus size={13} />添加
              </UIButton>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  )
})
