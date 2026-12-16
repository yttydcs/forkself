import type { CatalogActivity, CatalogErrorCode, InspectResult, Machine, Model } from './types'

export type EnsureCatalogParams = {
  machineId: string
  harnessId: string
  cwd: string
  projectId?: string
  modelId?: string
  sessionId?: string
  warmCluster?: boolean
}

export type EnsureCatalogOptions =
  | boolean
  | {
      force?: boolean
      sessionId?: string
      warmCluster?: boolean
    }

export type EnsureCatalogFn = (params: EnsureCatalogParams, options?: EnsureCatalogOptions) => void

export type ModelSettingsEntryState = {
  loading?: boolean
  activity?: CatalogActivity
  error?: string | null
  errorCode?: CatalogErrorCode
  warnings?: string[]
  owner?: symbol
}

export type CatalogCacheEntry = {
  result?: InspectResult
  loading: boolean
  error?: string | null
  owner?: symbol
  modelStates?: Record<string, ModelSettingsEntryState>
}

export type CatalogStatusAction = 'none' | 'refresh' | 'warm_cluster'

export type CatalogStatusDescription = {
  message: string | null
  warnings: string[]
  tone: 'neutral' | 'warning' | 'error'
  action: CatalogStatusAction
  actionLabel: string | null
}

export function isClusterOwner(machine: Machine | undefined, currentUserId?: string): boolean {
  if (!machine || machine.kind !== 'kubernetes_cluster') return false
  return !currentUserId || !machine.ownerId || machine.ownerId === currentUserId
}

export function catalogAutoRefreshSignal(machine: Machine | undefined, harnessId: string): string {
  if (!machine) return 'unknown'
  const harness = machine.harnesses.find((item) => item.id === harnessId)
  const revision = harness?.catalogRevision ?? 0
  const readiness = harness?.readinessRevision ?? 0
  if (machine.kind === 'kubernetes_cluster') {
    const readyReplicas = machine.clusterStatus?.readyReplicas ?? 0
    return `${revision}:${readiness}:cluster:${readyReplicas}`
  }
  return `${revision}:${readiness}`
}

export function catalogMachineVersion(machine: Machine | undefined, harnessId: string): string {
  if (!machine) return 'unknown'
  const harness = machine.harnesses.find((item) => item.id === harnessId)
  return `${machine.instanceId}:${machine.online}:${machine.revoked}:${harness?.available}:${harness?.capabilities.inspect}:${catalogAutoRefreshSignal(machine, harnessId)}`
}

export function describeCatalogErrorCode(errorCode: CatalogErrorCode): string {
  switch (errorCode) {
    case 'auth_required':
      return '当前 Harness 尚未登录或缺少有效账号凭据，请先登录或绑定账号池后重新读取'
    case 'timeout':
      return '读取模型目录超时，请检查目标机器或网络状态后重新读取'
    case 'unsupported':
      return '当前 Harness 暂不支持自动查询模型目录，将使用默认模型配置'
    case 'model_unavailable':
      return '当前账号或环境不支持所选模型，请切换其他模型或使用默认模型后重试'
    case 'startup_failed':
      return 'Harness 启动失败，无法读取模型目录，请检查目标机器上的安装与运行环境后重新读取'
  }
}

export type ModelSettingsStatusDescription = {
  message: string
  action: CatalogStatusAction
  actionLabel: string | null
}

function mentionsHiddenWarmAction(warning: string): boolean {
  return warning.includes('加载模型')
}

export function isModelSettingsUnloaded(
  catalog: InspectResult | undefined,
  models: readonly Model[],
  effectiveModelId: string,
  sessionConfig: boolean,
): boolean {
  if (!sessionConfig || !effectiveModelId) return false
  const status = catalog?.catalog
  if (!status || (status.state !== 'ready' && status.state !== 'stale')) return false
  const matchedModel = models.find((model) => model.id === effectiveModelId)
  if (!matchedModel) return false
  if (matchedModel.configOptions !== undefined) return false
  if (status.modelId === effectiveModelId && catalog.configOptions !== undefined) return false
  return true
}

export function hasModelSettingsFailure(modelState: ModelSettingsEntryState | undefined): boolean {
  return Boolean(
    modelState &&
    (modelState.activity === 'failed' || Boolean(modelState.error?.trim()) || Boolean(modelState.errorCode)),
  )
}

export function describeModelSettingsStatus(
  catalog: InspectResult | undefined,
  inspectError?: string | null,
  options?: { canWarmCluster?: boolean; modelState?: ModelSettingsEntryState; hasCachedOptions?: boolean },
): ModelSettingsStatusDescription {
  const modelState = options?.modelState
  const status = catalog?.catalog
  const activity = modelState?.activity ?? status?.activity
  const errorCode = modelState?.errorCode ?? status?.errorCode
  const effectiveError = modelState?.error?.trim() || inspectError?.trim() || status?.error?.trim() || ''
  const rawWarnings = (modelState?.warnings ?? catalog?.warnings ?? []).map((item) => item.trim()).filter(Boolean)

  if (errorCode || effectiveError || activity === 'failed') {
    if (errorCode) {
      const codeHint = describeCatalogErrorCode(errorCode)
      if (options?.hasCachedOptions) {
        return {
          message: effectiveError ? `${codeHint}（已保留上次缓存：${effectiveError}）` : `${codeHint}（已保留上次缓存）。`,
          action: 'refresh',
          actionLabel: '重新读取',
        }
      }
      return {
        message: effectiveError ? `${codeHint}（${effectiveError}）` : `${codeHint}。`,
        action: 'refresh',
        actionLabel: '重新读取',
      }
    }
    if (options?.hasCachedOptions) {
      return {
        message: effectiveError ? `模型设置刷新失败，已保留上次缓存：${effectiveError}` : '模型设置刷新失败，已保留上次缓存，请稍后重新读取。',
        action: 'refresh',
        actionLabel: '重新读取',
      }
    }
    return {
      message: effectiveError ? `模型设置读取失败：${effectiveError}` : '模型设置读取失败，请稍后重新读取。',
      action: 'refresh',
      actionLabel: '重新读取',
    }
  }

  if (activity === 'awaiting_worker') {
    const canWarmCluster = Boolean(options?.canWarmCluster)
    const visibleWarnings = canWarmCluster
      ? rawWarnings
      : rawWarnings.filter((warning) => !mentionsHiddenWarmAction(warning))
    const message = visibleWarnings.length > 0
      ? visibleWarnings[0]
      : canWarmCluster
        ? '该模型的思考强度设置尚未读取，可先用模型默认设置发送，或点击「加载模型设置」预热。'
        : '该模型的思考强度设置尚未读取，当前集群暂无在线 Worker，可先用模型默认设置发送，等待 Worker 就绪后将自动加载。'
    return {
      message,
      action: canWarmCluster ? 'warm_cluster' : 'none',
      actionLabel: canWarmCluster ? '加载模型设置' : null,
    }
  }

  if (activity === 'awaiting_credentials') {
    return {
      message: '该模型的思考强度设置尚未读取，正在等待或同步账号池凭据，可先用模型默认设置发送。',
      action: 'refresh',
      actionLabel: '重新读取',
    }
  }

  return {
    message: '此模型的原生设置尚未读取。',
    action: 'refresh',
    actionLabel: '重新读取',
  }
}

export function describeCatalogStatus(
  catalog: InspectResult | undefined,
  inspectError?: string | null,
  inspectLoading = false,
  options?: { canWarmCluster?: boolean },
): CatalogStatusDescription {
  if (inspectLoading) {
    return {
      message: '正在读取模型目录…',
      warnings: [],
      tone: 'neutral',
      action: 'none',
      actionLabel: null,
    }
  }

  const status = catalog?.catalog
  const state = status?.state
  const activity = status?.activity
  const errorCode = status?.errorCode
  const catalogError = status?.error?.trim() || ''
  const trimmedInspectError = inspectError?.trim() || ''
  const combinedError = trimmedInspectError && catalogError && catalogError !== trimmedInspectError
    ? `${trimmedInspectError}；${catalogError}`
    : trimmedInspectError || catalogError

  const seenWarnings = new Set<string>()
  const rawWarnings: string[] = []
  for (const warning of catalog?.warnings ?? []) {
    const trimmed = warning.trim()
    if (trimmed && !seenWarnings.has(trimmed)) {
      seenWarnings.add(trimmed)
      rawWarnings.push(trimmed)
    }
  }

  if (errorCode || combinedError || activity === 'failed') {
    let message: string
    if (errorCode) {
      const codeHint = describeCatalogErrorCode(errorCode)
      if (state === 'stale') {
        message = combinedError
          ? `${codeHint}（已保留上次缓存：${combinedError}）`
          : `${codeHint}（已保留上次缓存）。`
      } else {
        message = combinedError ? `${codeHint}（${combinedError}）` : `${codeHint}。`
      }
    } else if (combinedError) {
      message = state === 'stale'
        ? `模型目录刷新失败，已保留上次缓存：${combinedError}`
        : `模型目录读取失败：${combinedError}`
    } else {
      message = state === 'stale'
        ? '模型目录刷新失败，已保留上次缓存，请稍后重新读取。'
        : '模型目录读取失败，请稍后重新读取。'
    }
    const dedupedWarnings = rawWarnings.filter(
      (warning) =>
        warning !== catalogError &&
        warning !== trimmedInspectError &&
        warning !== combinedError &&
        warning !== message,
    )
    return {
      message,
      warnings: dedupedWarnings,
      tone: 'error',
      action: 'refresh',
      actionLabel: '重新读取',
    }
  }

  if (activity === 'awaiting_worker') {
    const canWarmCluster = Boolean(options?.canWarmCluster)
    const visibleWarnings = canWarmCluster
      ? rawWarnings
      : rawWarnings.filter((warning) => !mentionsHiddenWarmAction(warning))
    const message = visibleWarnings.length > 0
      ? visibleWarnings[0]
      : canWarmCluster
        ? '当前集群暂无在线 Worker，可直接以默认模型发送，或点击「加载模型」预热。'
        : '当前集群暂无在线 Worker，可直接以默认模型发送，等待 Worker 就绪后将自动加载。'
    return {
      message,
      warnings: visibleWarnings.length > 0 ? visibleWarnings.slice(1) : [],
      tone: 'neutral',
      action: canWarmCluster ? 'warm_cluster' : 'none',
      actionLabel: canWarmCluster ? '加载模型' : null,
    }
  }

  if (activity === 'awaiting_credentials') {
    const message = '正在等待或同步账号池凭据，完成后将自动加载模型（也可先用默认模型发送）。'
    return {
      message,
      warnings: rawWarnings.filter((warning) => warning !== message),
      tone: 'warning',
      action: 'refresh',
      actionLabel: '重新读取',
    }
  }

  if (activity === 'refreshing') {
    return {
      message: state === 'stale' ? '正在后台刷新模型目录，当前使用上次缓存。' : '正在刷新模型目录…',
      warnings: rawWarnings,
      tone: 'neutral',
      action: 'refresh',
      actionLabel: '重新读取',
    }
  }

  if (state === 'stale') {
    return {
      message: '当前使用上次读取的模型目录。',
      warnings: rawWarnings,
      tone: 'neutral',
      action: 'refresh',
      actionLabel: '重新读取',
    }
  }

  if (state === 'unloaded') {
    if (rawWarnings.length > 0) {
      return {
        message: rawWarnings[0],
        warnings: rawWarnings.slice(1),
        tone: 'warning',
        action: 'refresh',
        actionLabel: '重新读取',
      }
    }
    return {
      message: '此 Harness 的模型与原生设置尚未读取。',
      warnings: [],
      tone: 'neutral',
      action: 'refresh',
      actionLabel: '重新读取',
    }
  }

  if (rawWarnings.length > 0) {
    return {
      message: null,
      warnings: rawWarnings,
      tone: 'warning',
      action: 'none',
      actionLabel: null,
    }
  }

  return {
    message: null,
    warnings: [],
    tone: 'neutral',
    action: 'none',
    actionLabel: null,
  }
}
