import { useCallback, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import { catalogMachineVersion } from './catalog-status'
import type {
  CatalogCacheEntry,
  EnsureCatalogFn,
  EnsureCatalogOptions,
  EnsureCatalogParams,
  ModelSettingsEntryState,
} from './catalog-status'
import type { InspectInput, InspectResult, Machine, Operation, Session } from './types'
import { errorMessage } from './use-platform'

export type CatalogEntry = CatalogCacheEntry

type CatalogFlight = {
  request: symbol
  version: string
  stableScope: string
  force: boolean
  expectedIdentity: string
  expectedInstance?: string
  signal: AbortSignal
  settled: boolean
  baseEpoch: number
  pendingFollowup?: { params: EnsureCatalogParams; version: string }
}

export function catalogCacheKey(
  machineId: string,
  harnessId: string,
  cwd: string,
  projectId?: string,
  sessionId?: string,
): string {
  const base = `${machineId}::${harnessId}::${cwd}::${projectId ?? ''}`
  return sessionId ? `${base}::session:${sessionId}` : base
}

export function pruneModelStatesAfterBase(
  prevStates: Record<string, ModelSettingsEntryState> | undefined,
  prevResult: InspectResult | undefined,
  incomingResult: InspectResult,
  nextResult: InspectResult,
  clearLoading: boolean,
): Record<string, ModelSettingsEntryState> | undefined {
  if (!prevStates) return undefined
  const incomingSucceeded = Boolean(
    incomingResult.catalog?.state === 'ready' &&
    (!incomingResult.catalog.activity || incomingResult.catalog.activity === 'idle') &&
    !incomingResult.catalog.error &&
    !incomingResult.catalog.errorCode,
  )
  const prevModelsById = new Map((prevResult?.models ?? []).map((model) => [model.id, model]))
  const incomingModelsById = new Map((incomingResult.models ?? []).map((model) => [model.id, model]))
  const nextModelsById = new Map((nextResult.models ?? []).map((model) => [model.id, model]))
  let changed = false
  const next: Record<string, ModelSettingsEntryState> = {}
  for (const [modelId, state] of Object.entries(prevStates)) {
    const nextModel = nextModelsById.get(modelId)
    const incomingModel = incomingModelsById.get(modelId)
    const prevModel = prevModelsById.get(modelId)
    const isFailure = state.activity === 'failed' || Boolean(state.error?.trim()) || Boolean(state.errorCode)
    const incomingProbedThisModel = Boolean(
      incomingSucceeded &&
      incomingResult.catalog?.modelId === modelId &&
      (incomingModel?.configOptions !== undefined || incomingResult.configOptions !== undefined),
    )
    const incomingBroughtFreshOptions = incomingSucceeded && incomingModel?.configOptions !== undefined && prevModel?.configOptions === undefined
    if (!nextModel || incomingProbedThisModel || incomingBroughtFreshOptions || (incomingSucceeded && incomingModel?.configOptions !== undefined && !isFailure)) {
      changed = true
      continue
    }
    if (clearLoading && state.loading) {
      changed = true
      if (state.activity || state.error || state.errorCode || state.warnings?.length) {
        next[modelId] = { ...state, loading: false }
      }
      continue
    }
    next[modelId] = state
  }
  const keys = Object.keys(next)
  if (!keys.length) return undefined
  return changed ? next : prevStates
}

function isReadyCommandOnlyCatalog(result: InspectResult): boolean {
  return result.catalog?.state === 'ready' &&
    (!result.catalog.activity || result.catalog.activity === 'idle') &&
    !result.catalog.error && !result.catalog.errorCode &&
    result.capabilities.commands && !result.capabilities.models && !result.capabilities.modelSelection &&
    !result.models?.length
}

export function mergeModelCatalogResult(existing: InspectResult | undefined, incoming: InspectResult, modelId: string): InspectResult {
  // An ACP server can advertise commands without a model picker. Only a fresh base catalog can restore the model list.
  if (isReadyCommandOnlyCatalog(incoming)) return mergeBaseCatalogResult(existing, incoming, false)
  if (existing && isReadyCommandOnlyCatalog(existing)) return existing
  const incomingModel = incoming.models?.find((model) => model.id === modelId)
  const resolvedConfigOptions = incomingModel?.configOptions ?? incoming.configOptions
  const incomingModelNotSucceeded =
    incoming.catalog?.activity === 'failed' ||
    incoming.catalog?.activity === 'awaiting_worker' ||
    incoming.catalog?.activity === 'awaiting_credentials' ||
    Boolean(incoming.catalog?.error) ||
    Boolean(incoming.catalog?.errorCode)
  if (!existing || !existing.models?.length) {
    if (resolvedConfigOptions === undefined) return incoming
    const models = incoming.models?.map((model) => (model.id === modelId ? { ...model, configOptions: resolvedConfigOptions } : model))
    return {
      ...incoming,
      ...(models ? { models } : {}),
      configOptions: resolvedConfigOptions,
    }
  }
  if (!existing.models.some((model) => model.id === modelId)) {
    return existing
  }
  const mergedModels = existing.models.map((model) => {
    const fromIncoming = incoming.models?.find((item) => item.id === model.id)
    if (model.id === modelId) {
      return {
        ...model,
        ...(resolvedConfigOptions !== undefined ? { configOptions: resolvedConfigOptions } : {}),
      }
    }
    if (fromIncoming?.configOptions !== undefined && model.configOptions === undefined) {
      return { ...model, configOptions: fromIncoming.configOptions }
    }
    return model
  })
  if (resolvedConfigOptions === undefined || incomingModelNotSucceeded) {
    return {
      ...existing,
      models: mergedModels,
    }
  }
  const nextCatalog = incoming.catalog
    ? {
        ...(existing.catalog ?? incoming.catalog),
        state: incoming.catalog.state === 'unloaded' && existing.catalog?.state ? existing.catalog.state : incoming.catalog.state,
        modelId,
        ...(incoming.catalog.fetchedAt !== undefined ? { fetchedAt: incoming.catalog.fetchedAt } : {}),
        ...(incoming.catalog.lastAttemptAt !== undefined ? { lastAttemptAt: incoming.catalog.lastAttemptAt } : {}),
        ...(incoming.catalog.revision !== undefined ? { revision: incoming.catalog.revision } : {}),
        activity: incoming.catalog.activity ?? 'idle',
        error: incoming.catalog.error,
        errorCode: incoming.catalog.errorCode,
      }
    : existing.catalog
  return {
    ...existing,
    models: mergedModels,
    configOptions: resolvedConfigOptions,
    ...(incoming.warnings !== undefined ? { warnings: incoming.warnings } : {}),
    ...(nextCatalog ? { catalog: nextCatalog } : {}),
  }
}

export function mergeBaseCatalogResult(existing: InspectResult | undefined, incoming: InspectResult, preserveExistingOptions: boolean): InspectResult {
  const incomingFailedOrUnloaded =
    incoming.catalog?.state === 'unloaded' ||
    incoming.catalog?.activity === 'failed' ||
    incoming.catalog?.activity === 'awaiting_worker' ||
    incoming.catalog?.activity === 'awaiting_credentials' ||
    Boolean(incoming.catalog?.error) ||
    Boolean(incoming.catalog?.errorCode)
  if (existing?.models?.length && !incoming.models?.length && incomingFailedOrUnloaded) {
    const incomingCatalog = incoming.catalog
    return {
      ...existing,
      ...(incoming.tokens !== undefined ? { tokens: incoming.tokens } : {}),
      ...(incoming.warnings !== undefined ? { warnings: incoming.warnings } : {}),
      catalog: {
        state: 'stale',
        ...(existing.catalog?.modelId !== undefined ? { modelId: existing.catalog.modelId } : {}),
        ...(existing.catalog?.fetchedAt !== undefined ? { fetchedAt: existing.catalog.fetchedAt } : {}),
        ...(incomingCatalog?.revision !== undefined
          ? { revision: incomingCatalog.revision }
          : existing.catalog?.revision !== undefined
            ? { revision: existing.catalog.revision }
            : {}),
        ...(incomingCatalog?.activity !== undefined ? { activity: incomingCatalog.activity } : {}),
        ...(incomingCatalog?.error !== undefined ? { error: incomingCatalog.error } : {}),
        ...(incomingCatalog?.errorCode !== undefined ? { errorCode: incomingCatalog.errorCode } : {}),
        ...(incomingCatalog?.lastAttemptAt !== undefined
          ? { lastAttemptAt: incomingCatalog.lastAttemptAt }
          : existing.catalog?.lastAttemptAt !== undefined
            ? { lastAttemptAt: existing.catalog.lastAttemptAt }
            : {}),
      },
    }
  }
  const preservedTokens =
    incoming.tokens === undefined && existing?.tokens !== undefined
      ? {
          tokens: existing.tokens,
          capabilities: {
            ...incoming.capabilities,
            skills: incoming.capabilities.skills || existing.capabilities.skills,
            commands: incoming.capabilities.commands || existing.capabilities.commands,
          },
        }
      : {}
  const revisionAdvanced = Boolean(
    incoming.catalog?.revision !== undefined &&
    existing?.catalog?.revision !== undefined &&
    incoming.catalog.revision > existing.catalog.revision,
  )
  if (!preserveExistingOptions || revisionAdvanced || !existing?.models?.length || !incoming.models?.length) {
    return { ...incoming, ...preservedTokens }
  }
  const existingById = new Map(existing.models.map((model) => [model.id, model]))
  const mergedModels = incoming.models.map((model) => {
    if (model.configOptions !== undefined) return model
    const prev = existingById.get(model.id)
    return prev?.configOptions !== undefined ? { ...model, configOptions: prev.configOptions } : model
  })
  return { ...incoming, ...preservedTokens, models: mergedModels }
}

export function useCatalogCache(options: {
  api: PlatformApi
  authPhase: string
  identityAbortRef: RefObject<AbortController>
  machinesRef: RefObject<readonly Machine[]>
  sessionsRef: RefObject<readonly Session[]>
}) {
  const { api, authPhase, identityAbortRef, machinesRef, sessionsRef } = options
  const [catalogCache, setCatalogCache] = useState<Record<string, CatalogEntry>>({})
  const catalogCacheRef = useRef(catalogCache)
  catalogCacheRef.current = catalogCache

  const catalogFlightRef = useRef<Map<string, CatalogFlight>>(new Map())
  const ensureCatalogRef = useRef<EnsureCatalogFn | null>(null)
  const catalogGenerationRef = useRef<Map<string, symbol>>(new Map())
  const catalogBaseEpochRef = useRef<Map<string, number>>(new Map())
  const catalogAttemptedRef = useRef<Map<string, string>>(new Map())

  const ensureCatalog = useCallback((params: EnsureCatalogParams, ensureOptions?: EnsureCatalogOptions) => {
    if (authPhase !== 'authenticated' || !api.accountVerified) return
    const force = typeof ensureOptions === 'boolean' ? ensureOptions : Boolean(ensureOptions?.force)
    const sessionId = params.sessionId ?? (typeof ensureOptions === 'object' ? ensureOptions?.sessionId : undefined)
    const warmCluster = Boolean(params.warmCluster || (typeof ensureOptions === 'object' ? ensureOptions?.warmCluster : false))
    const baseKey = catalogCacheKey(params.machineId, params.harnessId, params.cwd, params.projectId, sessionId)
    const attemptKey = params.modelId ? `${baseKey}::model:${params.modelId}` : baseKey
    const machine = machinesRef.current.find((item) => item.id === params.machineId)
    const harness = machine?.harnesses.find((item) => item.id === params.harnessId)
    const baseVersion = catalogMachineVersion(machine, params.harnessId)
    const linkedSession = sessionId ? sessionsRef.current.find((item) => item.id === sessionId) : undefined
    const sessionPhase = linkedSession ? (linkedSession.status === 'opening' ? 'opening' : 'settled') : ''
    const version = linkedSession
      ? `${baseVersion}:session:${linkedSession.id}:${sessionPhase}:${linkedSession.modelId ?? ''}`
      : baseVersion
    const baseStableScope = machine
      ? `${machine.instanceId}:${machine.online}:${machine.revoked}:${harness?.available}:${harness?.capabilities.inspect}:${harness?.catalogRevision ?? 0}`
      : 'unknown'
    const stableScope = linkedSession
      ? `${baseStableScope}:session:${linkedSession.id}:${sessionPhase}:${linkedSession.modelId ?? ''}`
      : baseStableScope
    const activeFlight = catalogFlightRef.current.get(attemptKey)
    const inFlightSameVersion = Boolean(activeFlight && !activeFlight.settled && activeFlight.version === version)
    const inFlightSameStableScope = Boolean(
      activeFlight &&
      !activeFlight.settled &&
      !activeFlight.force &&
      activeFlight.stableScope === stableScope,
    )
    const alreadyAttempted = catalogAttemptedRef.current.get(attemptKey) === version
    const cachedResult = catalogCacheRef.current[baseKey]?.result
    const unloadedNeedsWarmup = !params.modelId && cachedResult?.catalog?.state === 'unloaded' && !alreadyAttempted
    if (!force) {
      if (inFlightSameVersion) return
      if (inFlightSameStableScope && activeFlight) {
        activeFlight.pendingFollowup = { params, version }
        return
      }
      if (alreadyAttempted && !unloadedNeedsWarmup) return
    }
    const expectedIdentity = api.identityKey
    const expectedInstance = machine?.instanceId
    const request = Symbol(attemptKey)
    const signal = identityAbortRef.current.signal
    const flight: CatalogFlight = {
      request,
      version,
      stableScope,
      force,
      expectedIdentity,
      expectedInstance,
      signal,
      settled: false,
      baseEpoch: catalogBaseEpochRef.current.get(baseKey) ?? 0,
    }
    const finishFlight = () => {
      flight.settled = true
      if (catalogFlightRef.current.get(attemptKey)?.request === request) catalogFlightRef.current.delete(attemptKey)
    }
    const clearLoadingIfOwner = () => {
      setCatalogCache((current) => {
        const entry = current[baseKey]
        if (!entry) return current
        if (params.modelId) {
          const modelState = entry.modelStates?.[params.modelId]
          if (!modelState || modelState.owner !== request || !modelState.loading) return current
          return {
            ...current,
            [baseKey]: {
              ...entry,
              modelStates: {
                ...entry.modelStates,
                [params.modelId]: { ...modelState, loading: false },
              },
            },
          }
        }
        if (entry.owner !== request || !entry.loading) return current
        return { ...current, [baseKey]: { ...entry, loading: false } }
      })
    }
    const syncSameVersionModelFlights = (nextEpoch: number) => {
      if (force) return
      for (const [flightKey, itemFlight] of catalogFlightRef.current.entries()) {
        if (
          flightKey.startsWith(`${baseKey}::model:`) &&
          !itemFlight.settled &&
          itemFlight.version === version &&
          itemFlight.baseEpoch === nextEpoch - 1
        ) {
          itemFlight.baseEpoch = nextEpoch
        }
      }
    }
    if (!params.modelId) {
      const nextEpoch = (catalogBaseEpochRef.current.get(baseKey) ?? 0) + 1
      catalogBaseEpochRef.current.set(baseKey, nextEpoch)
      flight.baseEpoch = nextEpoch
      syncSameVersionModelFlights(nextEpoch)
      if (force) {
        for (const attemptedKey of catalogAttemptedRef.current.keys()) {
          if (attemptedKey.startsWith(`${baseKey}::model:`)) catalogAttemptedRef.current.delete(attemptedKey)
        }
      }
    }
    catalogGenerationRef.current.set(attemptKey, request)
    catalogFlightRef.current.set(attemptKey, flight)
    catalogAttemptedRef.current.set(attemptKey, version)
    setCatalogCache((current) => {
      const existing = current[baseKey]
      if (params.modelId) {
        return {
          ...current,
          [baseKey]: {
            ...(existing ?? { loading: false }),
            modelStates: {
              ...existing?.modelStates,
              [params.modelId]: {
                ...existing?.modelStates?.[params.modelId],
                loading: true,
                error: null,
                owner: request,
              },
            },
          },
        }
      }
      return {
        ...current,
        [baseKey]: {
          ...existing,
          loading: true,
          error: null,
          owner: request,
        },
      }
    })
    void api.inspectAndWait(
      params.machineId,
      params.harnessId,
      {
        kind: 'catalog',
        cwd: params.cwd,
        ...(params.projectId ? { projectId: params.projectId } : {}),
        ...(params.modelId ? { modelId: params.modelId } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(warmCluster ? { warmCluster: true } : {}),
        refreshPolicy: force ? 'force' : 'auto',
      },
      { signal },
    ).then(
      (result) => {
        finishFlight()
        if (
          api.identityKey !== expectedIdentity ||
          signal.aborted ||
          catalogGenerationRef.current.get(attemptKey) !== request ||
          (params.modelId && (catalogBaseEpochRef.current.get(baseKey) ?? 0) !== flight.baseEpoch) ||
          machinesRef.current.find((item) => item.id === params.machineId)?.instanceId !== expectedInstance
        ) {
          clearLoadingIfOwner()
          return
        }
        const commandsOnly = isReadyCommandOnlyCatalog(result)
        if (!params.modelId || commandsOnly) {
          const nextEpoch = (catalogBaseEpochRef.current.get(baseKey) ?? 0) + 1
          catalogBaseEpochRef.current.set(baseKey, nextEpoch)
          // The empty list invalidates even same-revision settings requests, including late failures.
          if (!commandsOnly) syncSameVersionModelFlights(nextEpoch)
        }
        const incomingModel = params.modelId ? result.models?.find((item) => item.id === params.modelId) : undefined
        const loadedOptions = Boolean(params.modelId && (incomingModel?.configOptions !== undefined || result.configOptions !== undefined))
        const resultNotSucceeded =
          result.catalog?.activity === 'failed' ||
          result.catalog?.activity === 'awaiting_worker' ||
          result.catalog?.activity === 'awaiting_credentials' ||
          Boolean(result.catalog?.error) ||
          Boolean(result.catalog?.errorCode)
        const resultStillUnsettled = params.modelId && !commandsOnly
          ? (!loadedOptions || resultNotSucceeded || result.catalog?.state === 'stale')
          : (result.catalog?.state === 'unloaded' || result.catalog?.state === 'stale' || resultNotSucceeded)
        setCatalogCache((current) => {
          const existing = current[baseKey]
          if (params.modelId && !commandsOnly) {
            const nextModelStates = { ...existing?.modelStates }
            if (loadedOptions && !resultNotSucceeded) {
              delete nextModelStates[params.modelId]
            } else {
              nextModelStates[params.modelId] = {
                loading: false,
                activity: result.catalog?.activity ?? (result.catalog?.error || result.catalog?.errorCode ? 'failed' : undefined),
                error: result.catalog?.error ?? null,
                errorCode: result.catalog?.errorCode,
                warnings: result.warnings,
                owner: request,
              }
            }
            return {
              ...current,
              [baseKey]: {
                ...(existing ?? { loading: false }),
                result: mergeModelCatalogResult(existing?.result, result, params.modelId),
                modelStates: Object.keys(nextModelStates).length ? nextModelStates : undefined,
              },
            }
          }
          const keepOtherLoading = Boolean(existing?.loading && existing.owner !== request)
          const nextResult = mergeBaseCatalogResult(existing?.result, result, !force)
          const nextModelStates = pruneModelStatesAfterBase(existing?.modelStates, existing?.result, result, nextResult, force)
          return {
            ...current,
            [baseKey]: {
              result: nextResult,
              loading: keepOtherLoading,
              error: null,
              owner: keepOtherLoading ? existing?.owner : request,
              ...(nextModelStates ? { modelStates: nextModelStates } : {}),
            },
          }
        })
        if (flight.pendingFollowup && flight.pendingFollowup.version !== version) {
          if (resultStillUnsettled) {
            const followupParams = flight.pendingFollowup.params
            queueMicrotask(() => {
              ensureCatalogRef.current?.(followupParams)
            })
          } else if (catalogAttemptedRef.current.get(attemptKey) === version) {
            catalogAttemptedRef.current.set(attemptKey, flight.pendingFollowup.version)
          }
        }
      },
      (caught) => {
        finishFlight()
        if (
          caught instanceof ApiError &&
          (caught.code === 'INSPECT_TIMEOUT' || caught.code === 'INSPECT_CANCELLED') &&
          catalogAttemptedRef.current.get(attemptKey) === version
        ) {
          catalogAttemptedRef.current.delete(attemptKey)
        }
        if (
          api.identityKey !== expectedIdentity ||
          catalogGenerationRef.current.get(attemptKey) !== request ||
          (params.modelId && (catalogBaseEpochRef.current.get(baseKey) ?? 0) !== flight.baseEpoch) ||
          machinesRef.current.find((item) => item.id === params.machineId)?.instanceId !== expectedInstance
        ) {
          clearLoadingIfOwner()
          return
        }
        if (signal.aborted) {
          clearLoadingIfOwner()
          return
        }
        setCatalogCache((current) => {
          const existing = current[baseKey]
          if (params.modelId) {
            return {
              ...current,
              [baseKey]: {
                ...(existing ?? { loading: false }),
                modelStates: {
                  ...existing?.modelStates,
                  [params.modelId]: {
                    ...existing?.modelStates?.[params.modelId],
                    loading: false,
                    error: errorMessage(caught),
                    owner: request,
                  },
                },
              },
            }
          }
          if (existing?.loading && existing.owner !== request) {
            return existing.error === null ? current : { ...current, [baseKey]: { ...existing, error: null } }
          }
          return { ...current, [baseKey]: { ...existing, loading: false, error: errorMessage(caught), owner: request } }
        })
        if (flight.pendingFollowup && flight.pendingFollowup.version !== version) {
          const followupParams = flight.pendingFollowup.params
          queueMicrotask(() => {
            ensureCatalogRef.current?.(followupParams)
          })
        }
      },
    )
  }, [api, authPhase, identityAbortRef, machinesRef, sessionsRef])
  ensureCatalogRef.current = ensureCatalog

  const runInspect = useCallback(
    async (
      targetMachineId: string,
      harnessId: string,
      input: InspectInput,
      signal?: AbortSignal,
      onCreated?: (operation: Operation) => void,
    ) => {
      const expected = api.identityKey
      const key = input.kind === 'catalog' ? catalogCacheKey(targetMachineId, harnessId, input.cwd, input.projectId, input.sessionId) : undefined
      const request = Symbol(key)
      const expectedInstance = machinesRef.current.find((item) => item.id === targetMachineId)?.instanceId
      const isForce = input.refreshPolicy === 'force' || Boolean(input.forceRefresh)
      let capturedBaseEpoch = key ? (catalogBaseEpochRef.current.get(key) ?? 0) : 0
      if (key) {
        if (!input.modelId) {
          capturedBaseEpoch += 1
          catalogBaseEpochRef.current.set(key, capturedBaseEpoch)
          if (isForce) {
            for (const attemptedKey of catalogAttemptedRef.current.keys()) {
              if (attemptedKey.startsWith(`${key}::model:`)) catalogAttemptedRef.current.delete(attemptedKey)
            }
          }
        }
        catalogGenerationRef.current.set(key, request)
        setCatalogCache((current) => ({ ...current, [key]: { ...current[key], loading: true, error: null, owner: request } }))
      }
      const isSameScopeOwner = () => Boolean(
        key &&
        expected === api.identityKey &&
        catalogGenerationRef.current.get(key) === request &&
        (!input.modelId || (catalogBaseEpochRef.current.get(key) ?? 0) === capturedBaseEpoch) &&
        machinesRef.current.find((item) => item.id === targetMachineId)?.instanceId === expectedInstance,
      )
      const releaseAbortedOwner = () => {
        if (!key || !isSameScopeOwner()) return
        const activeEnsure = catalogFlightRef.current.get(key)
        if (
          activeEnsure &&
          !activeEnsure.settled &&
          !activeEnsure.signal.aborted &&
          activeEnsure.expectedIdentity === expected &&
          activeEnsure.expectedInstance === expectedInstance
        ) {
          catalogGenerationRef.current.set(key, activeEnsure.request)
          setCatalogCache((current) => {
            const entry = current[key]
            if (!entry || entry.owner !== request) return current
            return { ...current, [key]: { ...entry, loading: true, owner: activeEnsure.request } }
          })
          return
        }
        setCatalogCache((current) => {
          const entry = current[key]
          if (!entry || entry.owner !== request) return current
          return {
            ...current,
            [key]: {
              ...entry,
              loading: false,
              error: entry.result ? entry.error ?? null : entry.error ?? '模型目录读取已取消，可前往设备刷新。',
            },
          }
        })
      }
      try {
        const result = await api.inspectAndWait(targetMachineId, harnessId, input, { signal, onCreated })
        if (signal?.aborted) releaseAbortedOwner()
        else if (key && isSameScopeOwner()) {
          const modelId = isReadyCommandOnlyCatalog(result) ? undefined : input.modelId
          if (!modelId) {
            catalogBaseEpochRef.current.set(key, (catalogBaseEpochRef.current.get(key) ?? 0) + 1)
          }
          setCatalogCache((current) => {
            const existing = current[key]
            const nextResult = modelId
              ? mergeModelCatalogResult(existing?.result, result, modelId)
              : mergeBaseCatalogResult(existing?.result, result, !isForce)
            const nextModelStates = modelId
              ? existing?.modelStates
              : pruneModelStatesAfterBase(existing?.modelStates, existing?.result, result, nextResult, true)
            return {
              ...current,
              [key]: {
                result: nextResult,
                loading: false,
                error: null,
                owner: request,
                ...(nextModelStates ? { modelStates: nextModelStates } : {}),
              },
            }
          })
        }
        return result
      } catch (caught) {
        if (key && isSameScopeOwner()) {
          if (signal?.aborted) releaseAbortedOwner()
          else setCatalogCache((current) => ({ ...current, [key]: { ...current[key], loading: false, error: errorMessage(caught), owner: request } }))
        }
        throw caught
      }
    },
    [api, machinesRef],
  )

  const cancelInspect = useCallback((id: string) => api.cancelInspection(id), [api])

  const reset = useCallback(() => {
    catalogFlightRef.current.clear()
    catalogGenerationRef.current.clear()
    catalogBaseEpochRef.current.clear()
    catalogAttemptedRef.current.clear()
    catalogCacheRef.current = {}
    setCatalogCache({})
  }, [])

  return {
    catalogCache,
    ensureCatalog,
    runInspect,
    cancelInspect,
    reset,
  }
}
