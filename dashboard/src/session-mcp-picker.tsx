import { useEffect, useState } from 'react'
import type { PlatformApi } from './api'
import type { Configuration } from './resource-contract'
import { Button, Modal, Notice } from './ui'

const MAX_RESOURCES = 8

export function SessionMcpPicker({ api, machineName, selectedIds, onApply, close }: {
  api: Pick<PlatformApi, 'configurations'>
  machineName: string
  selectedIds: string[]
  onApply: (ids: string[]) => void
  close: () => void
}) {
  const [items, setItems] = useState<Configuration[]>()
  const [draft, setDraft] = useState(selectedIds)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    // This endpoint lists the signed-in account's metadata only. Never fetch configuration bodies here.
    void api.configurations(controller.signal).then(({ configurations }) => {
      if (controller.signal.aborted) return
      setItems(configurations.filter(item => item.category === 'mcp' && item.kind === 'json'))
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [api, attempt])

  const selected = items ? draft.filter(id => items.some(item => item.id === id)) : draft
  const term = query.trim().toLowerCase()
  const visible = items?.filter(item => !term || `${item.name} ${item.filename}`.toLowerCase().includes(term))
  const full = selected.length >= MAX_RESOURCES

  return (
    <Modal title="选择 HTTP MCP" close={close}>
      <div className="dialog-body">
        <p>本会话将在「{machineName}」使用所选个人配置。每次恢复时会重新读取最新配置。</p>
        <span className="field-hint">仅支持 HTTP。认证可用直接令牌或 {'{{secret.*}}'}，暂不支持 bearerTokenEnvVar。</span>
        {failed ? (
          <Notice tone="error">
            无法读取个人配置列表。
            <Button size="sm" variant="quiet" onClick={() => { setFailed(false); setAttempt(value => value + 1) }}>重试</Button>
          </Notice>
        ) : !items ? (
          <span className="field-hint" role="status">正在读取个人配置…</span>
        ) : !items.length ? (
          <Notice tone="info">暂无可选配置。请先在个人配置库中添加 HTTP MCP JSON。</Notice>
        ) : (
          <>
            {items.length > MAX_RESOURCES ? (
              <input type="search" aria-label="搜索 MCP 配置" placeholder="搜索名称或文件名" value={query} onChange={event => setQuery(event.target.value)} />
            ) : null}
            <div className="session-mcp-list" role="group" aria-label="个人 MCP 配置">
              {visible?.map(item => {
                const checked = selected.includes(item.id)
                return (
                  <label key={item.id}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && full}
                      onChange={() => setDraft(checked ? selected.filter(id => id !== item.id) : [...selected, item.id])}
                    />
                    <span>{item.name}<small>{item.filename}</small></span>
                  </label>
                )
              })}
              {!visible?.length ? <span className="field-hint">未找到匹配的配置。</span> : null}
            </div>
          </>
        )}
        {draft.length !== selected.length ? <Notice>有配置已不可用，确认后将移除。</Notice> : null}
        <div className="dialog-actions">
          <span className="dialog-actions-start field-hint" aria-live="polite">已选 {selected.length} / {MAX_RESOURCES}</span>
          {draft.length ? <Button variant="quiet" onClick={() => setDraft([])}>清空</Button> : null}
          <Button onClick={close}>取消</Button>
          <Button variant="primary" disabled={!items && draft.length > 0} onClick={() => onApply(selected)}>确认</Button>
        </div>
      </div>
    </Modal>
  )
}
