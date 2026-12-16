import { memo, useEffect, useState } from 'react'
import { Menu, RefreshCw } from 'lucide-react'
import type { PlatformApi } from '@/api'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, UIButton } from '@/components/ui'
import type { AutomationInventoryItem, ScopeRef } from '@/kernel-contract'
import type { Project } from '@/types'
import { Notice } from '@/ui'
import { errorMessage } from '@/use-platform'
import './automation-workbench.css'

export type AutomationFocusScope = {
  scope?: ScopeRef
  nonce: number
}

export type AutomationWorkbenchProps = {
  api: PlatformApi
  active: boolean
  isAdmin?: boolean
  projects?: readonly Project[]
  focusScope?: AutomationFocusScope | null
  onOpenNavigation?: () => void
}

export const AutomationWorkbench = memo(function AutomationWorkbench({
  api, active, isAdmin, projects = [], focusScope, onOpenNavigation,
}: AutomationWorkbenchProps) {
  const [selection, setSelection] = useState('personal')
  const [revision, setRevision] = useState(0)
  const [profiles, setProfiles] = useState<AutomationInventoryItem[]>()
  const [error, setError] = useState('')
  const options = [
    { value: 'personal', label: '个人空间' },
    ...projects.map(project => ({ value: 'project:' + project.id, label: '项目 · ' + project.name })),
    ...(isAdmin ? [{ value: 'system', label: '系统全局' }] : []),
  ]
  const key = options.some(item => item.value === selection) ? selection : 'personal'
  useEffect(() => {
    const target = focusScope?.scope
    if (target) setSelection(target.scope === 'project' ? 'project:' + target.id : target.scope)
  }, [focusScope])

  useEffect(() => {
    if (!active || api.hasLegacyCredential) return
    const controller = new AbortController()
    const { signal } = controller
    const scope = key === 'system' ? 'system' : key === 'personal' ? 'personal' : 'project'
    setProfiles(undefined)
    setError('')
    api.discoverAutomation({ scope, ...(scope === 'project' ? { scopeId: key.slice(8) } : {}), kind: 'profiles' }, signal)
      .then(result => { if (!signal.aborted) setProfiles(result.items) })
      .catch(error => { if (!signal.aborted) setError(errorMessage(error)) })
    return () => controller.abort()
  }, [active, api, key, revision])

  return <div className="automation-shell">
    <header className="automation-header">
      <div className="automation-header-left">
        {onOpenNavigation && <UIButton type="button" variant="ghost" size="icon-sm" className="module-context-toggle"
          aria-label="打开配置导航" onClick={onOpenNavigation}><Menu size={16} /></UIButton>}
        <h1>岗位配置</h1>
        <Select value={key} onValueChange={setSelection}>
          <SelectTrigger size="sm" aria-label="配置作用域" className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            {options.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <UIButton variant="ghost" size="icon-sm" aria-label="刷新岗位" onClick={() => setRevision(value => value + 1)}>
        <RefreshCw size={14} />
      </UIButton>
    </header>
    <div className="automation-scroll">
      <div className="automation-inner">
        {error ? <Notice tone="error">{error}</Notice> : !profiles ? <p>正在加载岗位…</p> : !profiles.length ? <p>当前空间还没有岗位。</p>
        : profiles.map(item => <section className="management-section" key={item.id}>
          <h3>{item.name || item.id}</h3>
          <small>{item.id}{item.version !== undefined && ' · 版本 ' + item.version}</small>
        </section>)}
      </div>
    </div>
  </div>
})
