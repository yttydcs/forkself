import { useEffect, useState } from 'react'
import type { PlatformApi } from './api'
import type { MessageInteraction } from './message-contract'
import { Notice, time } from './ui'
import { errorMessage } from './use-platform'

const stage = { case_owner: 'Case 负责人', project_coordinator: '项目总控', human: '本人' }
const status = { resolved: '已处理', open: '待处理', expired: '已过期', canceled: '已取消', superseded: '已被替代' }

export function WorkCaseDecisions({ api, projectId, caseId, reload }: {
  api: PlatformApi; projectId: string; caseId: string; reload: number
}) {
  const [items, setItems] = useState<MessageInteraction[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    api.listMessageInteractions({ scope: 'project', projectId, status: 'all', limit: 200 }, signal).then(result => {
      if (signal.aborted) return
      setItems(result.interactions.filter(entry =>
        entry.scope === 'project' && entry.projectId === projectId && entry.workCaseId === caseId && entry.caseStage))
      setError('')
    }).catch(err => {
      if (signal.aborted) return
      setItems(undefined)
      setError(errorMessage(err))
    })
    return () => controller.abort()
  }, [api, projectId, caseId, reload])
  return <section className="cb-decisions" aria-label="近期业务决策">
    {error ? <Notice tone="error">{error}</Notice> : !items ? <p role="status">正在加载…</p>
        : items.length === 0 ? <p>近期没有相关的决策记录。</p>
          : items.map(item => <section key={item.id}>
            <strong>{item.title} · {item.caseStage && stage[item.caseStage]} · {status[item.status]}</strong>
            {item.summary && <p>{item.summary}</p>}
            {item.escalationReason && <p>上报原因 · {item.escalationReason}</p>}
            {item.resolution?.answerText && <p>答复 · {item.resolution.answerText}</p>}
            <small>{time(item.updatedAt)}</small>
          </section>)}
    <small>仅显示最近 200 条可见项目记录中与此 Case 相关的决策。</small>
  </section>
}
