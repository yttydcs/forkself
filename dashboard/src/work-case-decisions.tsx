import { useEffect, useState } from 'react'
import type { PlatformApi } from './api'
import type { MessageInteraction } from './message-contract'
import { QuestionHistory, useQuestionClock } from './question-time'
import { Notice, time } from './ui'
import { errorMessage } from './use-platform'

export function WorkCaseDecisions({ api, projectId, caseId, reload }: {
  api: PlatformApi; projectId: string; caseId: string; reload: number
}) {
  const [items, setItems] = useState<MessageInteraction[]>()
  const [error, setError] = useState('')
  const now = useQuestionClock(Boolean(items?.some(item => item.status === 'open')))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let loading = false, queued = false
    async function refresh() {
      if (loading) {
        queued = true
        return
      }
      loading = true
      try {
        const result = await api.listMessageInteractions({ scope: 'project', projectId, status: 'all', limit: 200 }, signal)
        if (signal.aborted) return
        setItems(result.interactions.filter(entry =>
          entry.scope === 'project' && entry.projectId === projectId && entry.workCaseId === caseId && entry.caseStage))
        setError('')
      } catch (err) {
        if (!signal.aborted) setError(errorMessage(err))
      } finally {
        loading = false
        if (queued && !signal.aborted) {
          queued = false
          void refresh()
        }
      }
    }
    setItems(undefined)
    void refresh()
    window.addEventListener('forkself:questions-changed', refresh)
    return () => {
      window.removeEventListener('forkself:questions-changed', refresh)
      controller.abort()
    }
  }, [api, projectId, caseId, reload])
  return <section className="cb-decisions" aria-label="近期业务决策">
    {error ? <Notice tone="error">{error}</Notice> : !items ? <p role="status">正在加载…</p>
        : items.length === 0 ? <p>近期没有相关的决策记录。</p>
          : items.map(item => <section key={item.id}>
            <strong>{item.title}</strong>
            <QuestionHistory item={item} now={now} />
            {item.summary && item.summary !== item.title && <p>{item.summary}</p>}
            {item.resolution?.answerText && <p>答复 · {item.resolution.answerText}</p>}
            <small>{time(item.updatedAt)}</small>
          </section>)}
    <small>仅显示最近 200 条可见项目记录中与此 Case 相关的决策。</small>
  </section>
}
