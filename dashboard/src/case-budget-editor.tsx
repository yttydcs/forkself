import { useState } from 'react'
import { Checkbox, Input, UIButton } from '@/components/ui'
import type { BudgetInput, CaseBoardData } from './case-board-contract'
import { Notice } from './ui'
import './case-editor.css'

export function SessionLimit({ max, setMax, unlimited, setUnlimited, ceiling, autoFocus }: {
  max: string
  setMax: (value: string) => void
  unlimited: boolean
  setUnlimited: (value: boolean) => void
  ceiling: number
  autoFocus?: boolean
}) {
  return <div className="cb-limit">
    <label className="cb-setting">同时运行的会话上限
      <Input name="maxSessions" type="number" min={1} max={ceiling} required disabled={unlimited}
        value={unlimited ? '' : max} placeholder={unlimited ? '不限' : `1–${ceiling}`} onChange={event => setMax(event.target.value)} />
    </label>
    <label className="cb-check">
      <Checkbox checked={unlimited} onCheckedChange={value => setUnlimited(value === true)} data-modal-autofocus={autoFocus || undefined} />
      不限并发
    </label>
  </div>
}

export function BudgetEditor({ scope, budget, editable, save }: {
  scope: BudgetInput['scope']
  budget: CaseBoardData['budget'][BudgetInput['scope']]
  editable: boolean
  save: (input: BudgetInput) => void
}) {
  const [unlimited, setUnlimited] = useState(budget.maxSessions === 0)
  const [max, setMax] = useState(String(budget.maxSessions || budget.defaultMaxSessions || ''))
  const [reserve, setReserve] = useState(String(budget.foregroundReserve))
  const invalid = !unlimited && Number(reserve) > Math.max(0, Number(max) - 1)
  return <form className="cb-editor" onSubmit={event => {
    event.preventDefault()
    if (editable && !invalid) save({ scope, maxSessions: unlimited ? 0 : Number(max), foregroundReserve: unlimited ? 0 : Number(reserve),
      maxPerAccount: Number(new FormData(event.currentTarget).get('perAccount')) })
  }}>
    <div className="cb-budget-summary">
      <p>运行中 <strong>{budget.running} / {budget.maxSessions || '∞'}</strong>{budget.queued > 0 && `，${budget.queued} 个会话排队中`}</p>
      <p className="cb-hint">{scope === 'project' ? '项目成员共享，' : '所有项目与个人对话共享，'}{budget.defaultMaxSessions ? `默认同时运行 ${budget.defaultMaxSessions} 个会话` : '默认不限并发'}。其他预算仍然生效。</p>
    </div>
    {editable ? <>
      <SessionLimit max={max} setMax={setMax} unlimited={unlimited} setUnlimited={setUnlimited} ceiling={1024} autoFocus />
      {!unlimited && <>
        <label className="cb-setting">
          <span>前台预留<small className="cb-hint">为你发起的对话保留的名额。</small></span>
          <Input type="number" min={0} required value={reserve} aria-label="前台预留" aria-invalid={invalid} onChange={event => setReserve(event.target.value)} />
        </label>
        {invalid && <Notice tone="error">预留名额须少于同时运行的会话上限。</Notice>}
      </>}
      <label className="cb-setting">
        <span>每个账号的并发上限<small className="cb-hint">填 0 表示不限。</small></span>
        <Input type="number" name="perAccount" min={0} max={1024} required aria-label="每个账号的并发上限" defaultValue={budget.maxPerAccount} />
      </label>
      <div className="form-actions">
        {budget.configured && <UIButton variant="ghost" onClick={() => save({ scope, reset: true })}>恢复默认预算</UIButton>}
        <UIButton type="submit" variant="default" disabled={invalid || (!unlimited && !max)}>保存预算</UIButton>
      </div>
    </> : <>
      <p>前台预留 {budget.foregroundReserve} 个名额，每个账号{budget.maxPerAccount ? `最多同时运行 ${budget.maxPerAccount} 个会话` : '不限并发'}。</p>
      <p className="cb-hint">仅项目管理员可修改。</p>
    </>}
  </form>
}
