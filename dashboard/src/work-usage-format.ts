import { formatCaseDuration } from './case-dag'

export const views = [
  { value: 'days', label: '日期' }, { value: 'cases', label: 'Case' },
  { value: 'residents', label: '分身' }, { value: 'sessions', label: '会话' },
  { value: 'models', label: '模型' }, { value: 'tasks', label: '任务' },
] as const
export const tokenParts = [
  { key: 'inputTokens', label: '输入', color: 'var(--wo-blue)' },
  { key: 'cachedTokens', label: '缓存读取', color: 'var(--wo-teal)' },
  { key: 'cacheWriteTokens', label: '缓存写入', color: 'var(--wo-amber)' },
  { key: 'outputTokens', label: '输出', color: 'var(--wo-purple)' },
] as const

export const number = new Intl.NumberFormat('zh-CN').format
export const duration = (ms: number | null) => ms === null ? '—' : ms < 1000 ? ms + 'ms' : formatCaseDuration(ms)
export const utc = (stamp: string) => new Date(stamp).toISOString().slice(0, 16).replace('T', ' ')

export const compactNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format
