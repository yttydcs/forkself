import { useEffect, useMemo, useState } from 'react'

type Filters = { projects: boolean; machines: boolean; archived: boolean }
const defaults: Filters = { projects: true, machines: false, archived: false }
const listeners = new Set<(scope: string, filters: Filters) => void>()

export function workspaceFilterKey(scope: string) {
  return `ai-builder:workspace-filters:${scope}`
}

export function readWorkspaceFilters(scope: string | null): Filters {
  if (!scope) return defaults
  try {
    const raw = window.localStorage.getItem(workspaceFilterKey(scope))
    if (raw) {
      const value = JSON.parse(raw)
      if (typeof value?.projects === 'boolean' && typeof value.machines === 'boolean' && typeof value.archived === 'boolean') {
        return { projects: value.projects, machines: value.machines, archived: value.archived }
      }
    }
  } catch {
    // Corrupt or unavailable browser preferences should not block navigation.
  }
  return defaults
}

export function useWorkspaceFilters(accountScope: string | null, controlled?: { filters?: Filters; onChange: (filters: Filters) => void }) {
  const scope = controlled ? null : accountScope
  const initial = useMemo(() => readWorkspaceFilters(scope), [scope])
  const [selection, setSelection] = useState({ scope, filters: initial })
  const filters = controlled ? controlled.filters ?? defaults : selection.scope === scope ? selection.filters : initial

  // The mobile drawer and the mounted desktop rail share one account preference.
  useEffect(() => {
    if (!scope) return
    const sync = (changed: string, next: Filters) => {
      if (changed === scope) setSelection({ scope, filters: next })
    }
    listeners.add(sync)
    return () => { listeners.delete(sync) }
  }, [scope])

  function toggle(key: keyof Filters) {
    const next = { ...filters, [key]: !filters[key] }
    if (controlled) {
      controlled.onChange(next)
      return
    }
    if (!scope) {
      setSelection({ scope, filters: next })
      return
    }
    try {
      window.localStorage.setItem(workspaceFilterKey(scope), JSON.stringify(next))
    } catch {
      // Keep the current selection in memory if the browser denies persistence.
    }
    for (const listener of listeners) listener(scope, next)
  }
  return { filters, toggle }
}
