import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, parseMachine, parseSession, PlatformApi } from './api'
import {
  parseWorkspaceConflictDetails,
  parseWorkspaceInUseDetails,
  isPersonalWorkspace,
  parseWorkspace,
  parseWorkspaceDeleteResponse,
  parseWorkspaceDiffResponse,
  parseWorkspaceMergeBackResult,
  parseWorkspacesResponse,
  suggestWorkspaceBranchName,
  WorkspaceContractError,
  workspaceKindLabel,
} from './workspace-contract'

afterEach(() => vi.unstubAllGlobals())

const jsonResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const baseWorkspacePayload = {
  id: 'ws_0123456789abcdef0123456789abcdef',
  projectId: 'project_demo',
  isPersonal: false,
  isDefault: true,
  machineId: 'machine_1',
  machineName: 'dev-box',
  name: 'demo-main',
  kind: 'main',
  path: '/workspace/projects/project_demo/main',
  hasGit: true,
  repos: [
    {
      relPath: 'repo/service',
      remoteUrl: 'https://git.example.test/org/service.git',
      branch: 'main',
      baseBranch: 'main',
      baseCommit: 'abc1234',
      dirty: false,
    },
  ],
  status: 'ready',
  activeSessions: [
    {
      sessionId: 'sess_1',
      title: '实现工作区契约',
      status: 'idle',
      harnessId: 'codex',
    },
  ],
  createdAt: '2026-12-08T00:00:00Z',
  updatedAt: '2026-12-08T01:00:00Z',
}

describe('workspace-contract parsers & helpers', () => {
  it('parses Workspace, diff, merge-back, and delete payloads strictly', () => {
    const ws = parseWorkspace(baseWorkspacePayload)
    expect(ws.logicalWorkspaceId).toBeUndefined()
    expect(parseWorkspace({ ...baseWorkspacePayload, logicalWorkspaceId: 'shared' }).logicalWorkspaceId).toBe('shared')
    expect(() => parseWorkspace({ ...baseWorkspacePayload, logicalWorkspaceId: '  ' })).toThrow(WorkspaceContractError)
    expect(parseWorkspace({ ...baseWorkspacePayload, needsRebuild: true }).needsRebuild).toBe(true)
    expect(() => parseWorkspace({ ...baseWorkspacePayload, needsRebuild: 'true' })).toThrow(WorkspaceContractError)
    expect(ws.id).toBe(baseWorkspacePayload.id)
    expect(ws.kind).toBe('main')
    expect(ws.repos?.[0].remoteUrl).toBe('https://git.example.test/org/service.git')
    expect(ws.activeSessions?.[0].sessionId).toBe('sess_1')
    expect(isPersonalWorkspace(ws)).toBe(false)
    expect(workspaceKindLabel(ws.kind)).toBe('主工作区')
    expect(workspaceKindLabel('branch')).toBe('分支工作区')

    const list = parseWorkspacesResponse({ workspaces: [baseWorkspacePayload] })
    expect(list.workspaces).toHaveLength(1)

    const diff = parseWorkspaceDiffResponse({
      workspaceId: ws.id,
      path: ws.path,
      originPath: '/workspace/projects/project_demo/main',
      hasGit: true,
      clean: false,
      repos: [
        {
          relPath: 'repo/service',
          branch: 'ws/feat-a',
          baseBranch: 'main',
          baseCommit: 'abc1234',
          ahead: 2,
          behind: 0,
          dirty: true,
          stat: '1 file changed, 5 insertions(+)',
          diff: 'diff --git a/a.ts b/a.ts\n+export const ok = true',
        },
      ],
      nonGitChanges: [{ relPath: 'docs/notes.md', status: 'modified' }],
    })
    expect(diff.repos[0].ahead).toBe(2)
    expect(diff.nonGitChanges[0]).toEqual({ relPath: 'docs/notes.md', status: 'modified' })

    const merged = parseWorkspaceMergeBackResult({
      merged: true,
      repos: [{ relPath: 'repo/service', merged: true, strategy: 'ff-only', commit: 'def5678' }],
      nonGitApplied: 1,
    })
    expect(merged.merged).toBe(true)
    expect(merged.nonGitApplied).toBe(1)

    const deleted = parseWorkspaceDeleteResponse({ deleted: true, id: ws.id })
    expect(deleted).toEqual({ deleted: true, id: ws.id })
  })

  it('rejects malformed workspace payloads and unknown enums', () => {
    expect(() => parseWorkspace({ ...baseWorkspacePayload, kind: 'unknown' })).toThrow(WorkspaceContractError)
    expect(() => parseWorkspace({ ...baseWorkspacePayload, status: 'archived' })).toThrow(WorkspaceContractError)
    expect(() => parseWorkspace({ ...baseWorkspacePayload, id: '   ' })).toThrow(WorkspaceContractError)
    expect(() => parseWorkspaceDiffResponse({ workspaceId: 'ws_1', path: '/p', clean: 'yes' })).toThrow(WorkspaceContractError)
    expect(() => parseWorkspaceDiffResponse({ workspaceId: 'ws_1', path: '/p', clean: false, repos: [{ relPath: '.', ahead: -1 }] })).toThrow(WorkspaceContractError)
    expect(() => parseWorkspaceMergeBackResult({ merged: 'true', repos: [] })).toThrow(WorkspaceContractError)
    expect(() => parseWorkspaceDeleteResponse({ deleted: 'yes', id: 'ws_1' })).toThrow(WorkspaceContractError)
  })

  it('normalizes suggested branch names and extracts structured conflict details', () => {
    expect(suggestWorkspaceBranchName('Feat / Workspace Model')).toBe('ws/feat-workspace-model')
    expect(suggestWorkspaceBranchName('ws/already-prefixed')).toBe('ws/ws-already-prefixed')
    expect(suggestWorkspaceBranchName('   ')).toBe('')

    expect(
      parseWorkspaceConflictDetails({ relPath: 'repo/node', files: ['internal/ws.go', 'cmd/main.go'] }),
    ).toEqual([{ relPath: 'repo/node', conflicts: ['internal/ws.go', 'cmd/main.go'] }])
    expect(parseWorkspaceConflictDetails({ files: ['notes.txt'] })).toEqual([{ relPath: '.', conflicts: ['notes.txt'] }])
    expect(parseWorkspaceInUseDetails({ activeSessionCount: 1, activeSessions: baseWorkspacePayload.activeSessions })).toEqual({ count: 1, sessions: baseWorkspacePayload.activeSessions })
  })

  it('parses Session workspace projection fields and ClusterMachineConfig mode-A PVC fields', () => {
    const parsedSession = parseSession({
      id: 'sess_1',
      machineId: 'machine_1',
      harnessId: 'codex',
      cwd: '/workspace/projects/p1/workspaces/ws_b',
      title: '分支任务',
      status: 'idle',
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
      workspaceId: 'ws_b',
      workspaceName: 'feat-auth',
      workspaceKind: 'branch',
      workspaceOriginPath: '/workspace/projects/p1/main',
      workspaceBranch: 'ws/feat-auth',
      createdAt: '2026-12-08T00:00:00Z',
      updatedAt: '2026-12-08T00:00:00Z',
    })
    expect(parsedSession.workspaceId).toBe('ws_b')
    expect(parsedSession.workspaceKind).toBe('branch')
    expect(parsedSession.workspaceOriginPath).toBe('/workspace/projects/p1/main')
    expect(parsedSession.workspaceBranch).toBe('ws/feat-auth')

    const parsedCluster = parseMachine({
      id: 'cluster_1',
      kind: 'kubernetes_cluster',
      name: 'k3s-pool',
      os: 'linux',
      arch: 'amd64',
      version: '1',
      instanceId: 'inst_1',
      capacity: 4,
      roots: ['/workspace'],
      harnesses: [],
      lastSeen: '2026-12-08T00:00:00Z',
      online: true,
      revoked: false,
      clusterConfig: {
        deviceResourceId: 'dev_1',
        namespace: 'agents',
        image: 'registry.example.test/worker:latest',
        imagePullPolicy: 'IfNotPresent',
        controllerUrl: 'https://controller.example.test',
        minReplicas: 0,
        maxReplicas: 4,
        idleTtlSeconds: 600,
        workspaceStorage: 'pvc',
        workspaceStorageAccessMode: 'rwo',
        existingPvcName: 'shared-ws-pvc',
        storageSizeGiB: 40,
      },
    })
    expect(parsedCluster.clusterConfig?.workspaceStorageAccessMode).toBe('rwo')
    expect(parsedCluster.clusterConfig?.existingPvcName).toBe('shared-ws-pvc')
  })
})

describe('PlatformApi workspace endpoints', () => {
  it('calls all workspace endpoints with strict contract validation and supports createSession workspaceId', async () => {
    const branchPayload = {
      ...baseWorkspacePayload,
      id: 'ws_branch_1',
      name: 'feat-ui',
      kind: 'branch',
      parentWorkspaceId: baseWorkspacePayload.id,
      parentWorkspaceName: 'demo-main',
      originPath: baseWorkspacePayload.path,
      branchName: 'ws/feat-ui',
      path: '/workspace/projects/project_demo/workspaces/ws_branch_1',
    }
    const personalPayload = {
      ...baseWorkspacePayload,
      id: 'ws_personal_1',
      projectId: '',
      isPersonal: true,
      isDefault: true,
      name: '个人默认工作区',
      path: '/workspace/personal/user_1/default',
    }

    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      const headers = new Headers(init?.headers)
      if (url.pathname === '/api/v1/auth/me') {
        return jsonResponse({ user: { id: 'user_1', name: 'Fixture', email: 'fixture@example.test' }, csrfToken: 'synthetic-csrf' })
      }
      expect(init?.credentials).toBe('include')
      if (init?.method === 'GET') {
        expect(headers.has('Idempotency-Key')).toBe(false)
        expect(headers.has('X-CSRF-Token')).toBe(false)
      } else {
        expect(headers.get('Idempotency-Key')).toMatch(/^[\da-f]{32}$/i)
        expect(headers.get('X-CSRF-Token')).toBe('synthetic-csrf')
        expect(headers.get('X-AIBuilder-Request')).toBe('1')
      }
      if (url.pathname === '/api/v1/workspaces' && init?.method === 'GET') {
        expect(url.searchParams.get('machineId')).toBe('machine_1')
        if (url.searchParams.get('projectId') === 'personal') return jsonResponse({ workspaces: [personalPayload] })
        expect(url.searchParams.get('projectId')).toBe('project_demo')
        return jsonResponse({ workspaces: [baseWorkspacePayload, branchPayload] })
      }
      if (url.pathname === '/api/v1/workspaces' && init?.method === 'POST') {
        return jsonResponse({ workspace: branchPayload }, 201)
      }
      if (url.pathname === '/api/v1/workspaces/ensure-personal' && init?.method === 'POST') {
        return jsonResponse({ workspace: personalPayload })
      }
      if (url.pathname === `/api/v1/workspaces/${branchPayload.id}` && init?.method === 'GET') {
        return jsonResponse({ workspace: branchPayload })
      }
      if (url.pathname === `/api/v1/workspaces/${branchPayload.id}` && init?.method === 'PATCH') {
        return jsonResponse({ workspace: { ...branchPayload, name: 'feat-ui-v2' } })
      }
      if (url.pathname === `/api/v1/workspaces/${branchPayload.id}/diff` && init?.method === 'GET') {
        return jsonResponse({
          workspaceId: branchPayload.id,
          path: branchPayload.path,
          originPath: branchPayload.originPath,
          hasGit: true,
          clean: false,
          repos: [{ relPath: '.', branch: 'ws/feat-ui', dirty: true, diff: '+ok' }],
          nonGitChanges: [],
        })
      }
      if (url.pathname === `/api/v1/workspaces/${branchPayload.id}/merge-back` && init?.method === 'POST') {
        return jsonResponse(
          {
            error: {
              code: 'MERGE_CONFLICT',
              message: '合并存在冲突',
              relPath: 'repo/node',
              files: ['internal/a.go'],
            },
          },
          409,
        )
      }
      if (url.pathname === `/api/v1/workspaces/${branchPayload.id}` && init?.method === 'DELETE') {
        if (url.searchParams.get('force') === 'false') return jsonResponse({ error: { code: 'WORKSPACE_IN_USE', message: '仍在使用', activeSessionCount: 1, activeSessions: baseWorkspacePayload.activeSessions } }, 409)
        expect(url.searchParams.get('force')).toBe('true')
        return jsonResponse({ deleted: true, id: branchPayload.id })
      }
      if (url.pathname === '/api/v1/sessions' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        expect(body.workspaceId).toBe(branchPayload.id)
        expect(body).not.toHaveProperty('machineId')
        expect(body).not.toHaveProperty('cwd')
        return jsonResponse({
          id: 'sess_new',
          machineId: 'machine_1',
          harnessId: 'codex',
          cwd: branchPayload.path,
          title: '工作区会话',
          status: 'opening',
          workspaceId: branchPayload.id,
          workspaceName: branchPayload.name,
          workspaceKind: 'branch',
          workspaceBranch: branchPayload.branchName,
          capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
          createdAt: '2026-12-08T00:00:00Z',
          updatedAt: '2026-12-08T00:00:00Z',
        })
      }
      throw new Error(`Unexpected request: ${init?.method} ${input}`)
    })
    vi.stubGlobal('fetch', fetcher)

    const api = new PlatformApi('https://controller.example.test')
    await api.me()

    const listed = await api.listWorkspaces({ projectId: 'project_demo', machineId: 'machine_1' })
    expect(listed).toHaveLength(2)

    const created = await api.createWorkspace({
      projectId: 'project_demo',
      machineId: 'machine_1',
      kind: 'branch',
      parentWorkspaceId: baseWorkspacePayload.id,
      name: 'feat-ui',
      includeUncommitted: true,
    })
    expect(created.id).toBe(branchPayload.id)

    const personal = await api.ensurePersonalWorkspace('machine_1')
    expect(personal.isPersonal).toBe(true)
    await expect(api.listWorkspaces({ projectId: 'personal', machineId: 'machine_1' })).resolves.toEqual([personal])

    const fetched = await api.getWorkspace(branchPayload.id)
    expect(fetched.branchName).toBe('ws/feat-ui')

    const updated = await api.updateWorkspace(branchPayload.id, { name: 'feat-ui-v2' })
    expect(updated.name).toBe('feat-ui-v2')

    const diff = await api.getWorkspaceDiff(branchPayload.id)
    expect(diff.repos[0].branch).toBe('ws/feat-ui')

    let mergeErr: unknown
    try {
      await api.mergeBackWorkspace(branchPayload.id, { strategy: 'merge' })
    } catch (caught) {
      mergeErr = caught
    }
    expect(mergeErr).toBeInstanceOf(ApiError)
    expect((mergeErr as ApiError).status).toBe(409)
    expect((mergeErr as ApiError).code).toBe('MERGE_CONFLICT')
    expect(parseWorkspaceConflictDetails((mergeErr as ApiError).details)).toEqual([
      { relPath: 'repo/node', conflicts: ['internal/a.go'] },
    ])

    await expect(api.deleteWorkspace(branchPayload.id)).rejects.toMatchObject({
      code: 'WORKSPACE_IN_USE', details: { activeSessionCount: 1, activeSessions: baseWorkspacePayload.activeSessions },
    })
    const removed = await api.deleteWorkspace(branchPayload.id, true)
    expect(removed).toEqual({ deleted: true, id: branchPayload.id })

    const session = await api.createSession({
      harnessId: 'codex',
      workspaceId: branchPayload.id,
      title: '工作区会话',
    })
    expect(session.workspaceId).toBe(branchPayload.id)
    expect(session.workspaceKind).toBe('branch')
  })
})
