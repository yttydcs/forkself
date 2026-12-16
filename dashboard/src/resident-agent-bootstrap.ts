import type { PlatformApi } from './api'
import type { Project, ResidentAgent } from './types'

export type BootstrapStandardTeamResult = {
  agents: ResidentAgent[]
  createdAgents: number
  createdRoutes: number
  repairedRoutes: number
}

export const DEFAULT_PROJECT_RESIDENT_NAME = '项目常驻助手'

export async function bootstrapProjectResidentTeam(
  api: Pick<PlatformApi, 'listResidentAgents' | 'createResidentAgent'>,
  project: Pick<Project, 'id' | 'defaultMachineId' | 'defaultHarnessId' | 'defaultModelId'>,
  knownProjectAgents: readonly ResidentAgent[] = [],
): Promise<BootstrapStandardTeamResult> {
  const projectId = project.id
  const basePrefs = {
    ...(project.defaultMachineId ? { machineId: project.defaultMachineId } : {}),
    ...(project.defaultHarnessId ? { harnessId: project.defaultHarnessId } : {}),
    ...(project.defaultModelId ? { modelId: project.defaultModelId } : {}),
  }

  let existingAgents: ResidentAgent[] = [...knownProjectAgents]
  try {
    const listed = await api.listResidentAgents({ scope: 'project', projectId })
    existingAgents = listed.agents
  } catch {
    // Fallback to known local project agents if listing fails transiently.
  }

  let createdAgents = 0

  const existingDefault = existingAgents.find((agent) => agent.name === DEFAULT_PROJECT_RESIDENT_NAME)

  if (!existingDefault) {
    const created = await api.createResidentAgent({
      scope: 'project',
      projectId,
      name: DEFAULT_PROJECT_RESIDENT_NAME,
      description: '负责项目前台协作、现场诊断与后台事项交接',
      roleKind: 'specialist',
      instructions:
        '负责本项目的前台协作与日常排查。遇到需要异步执行、验证与审批的复杂任务时，通过已发布协议交接为后台事项。',
      enabled: true,
      sortOrder: 0,
      defaultWorktree: true,
      ...basePrefs,
    })
    existingAgents = [...existingAgents.filter((a) => a.id !== created.agent.id), created.agent]
    createdAgents += 1
  }

  return {
    agents: existingAgents,
    createdAgents,
    createdRoutes: 0,
    repairedRoutes: 0,
  }
}
