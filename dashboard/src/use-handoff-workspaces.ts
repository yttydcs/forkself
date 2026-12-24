import { useEffect, useMemo, useState } from 'react'
import type { PlatformApi } from './api'
import type { Session, Workspace } from './types'
import { errorMessage } from './use-platform'

type ProjectWorkspaces = {
  projectId: string
  items: Workspace[]
  error?: string
}

type MachineWorkspaces = { available: Workspace[]; matches: Workspace[] }

export function useHandoffWorkspaces(api: Pick<PlatformApi, 'listWorkspaces'>, source: Session) {
  const { projectId, machineId, workspaceId } = source
  const [result, setResult] = useState<ProjectWorkspaces>()
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!projectId) return
    const controller = new AbortController()
    const { signal } = controller
    void api.listWorkspaces({ projectId }, signal).then((list) => {
      if (signal.aborted) return
      const items = list.filter((ws) => ws.projectId === projectId && !ws.isPersonal)
      setResult({ projectId, items })
    }).catch((caught) => {
      if (!signal.aborted) setResult({ projectId, items: [], error: errorMessage(caught) })
    })
    return () => controller.abort()
  }, [api, projectId, revision])

  function reload() {
    setResult(undefined)
    setRevision((current) => current + 1)
  }

  const current = result?.projectId === projectId ? result : undefined
  const byMachine = useMemo(() => {
    const index = new Map<string, MachineWorkspaces>()
    const items = current?.items ?? []
    const origin = items.find((ws) => ws.id === workspaceId && ws.machineId === machineId)
    for (const ws of items) {
      if (ws.status !== 'ready' || ws.needsRebuild || !ws.path.trim()) continue
      const group: MachineWorkspaces = index.get(ws.machineId) ?? { available: [], matches: [] }
      group.available.push(ws)
      // Physical IDs are machine-local. A logical ID can identify multiple checkouts.
      const matches = ws.machineId === machineId
        ? ws.id === workspaceId
        : origin?.logicalWorkspaceId && ws.logicalWorkspaceId === origin.logicalWorkspaceId
      if (matches) group.matches.push(ws)
      index.set(ws.machineId, group)
    }
    return index
  }, [current, machineId, workspaceId])
  return { byMachine, loading: Boolean(projectId && !current), error: current?.error, reload }
}
