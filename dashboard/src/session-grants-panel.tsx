import { useEffect, useId, useMemo, useState } from 'react'
import { Menu, RefreshCw } from 'lucide-react'
import type { PlatformApi } from './api'
import { ChoicePicker } from './choice-picker'
import { Badge, Skeleton, UIButton } from './components/ui'
import { ResidentAgentModal } from './resident-agent-modal'
import { canBindResident, canChangeResidentManagement, type ResidentManagementContext } from './resident-management'
import { ResidentManagementDialog } from './resident-management-dialog'
import { grantTargetKey, type SessionGrantChange, type SessionGrants } from './session-grants-contract'
import { useToast } from './toast'
import type { Project, ResidentAgent, Session, UpdateResidentAgentInput } from './types'
import { ConfirmDialog, Notice, time, Tooltip } from './ui'
import { errorMessage } from './use-platform'
import './system-settings-panel.css'

export type SaveResidentPermissions = (input: UpdateResidentAgentInput, id: string) => Promise<void>

type Props = {
  api: PlatformApi
  projects?: readonly Project[]
  active: boolean
  isAdmin: boolean
  onOpenNavigation: () => void
  onBusyChange: (busy: boolean) => void
  onSaveResidentPermissions?: SaveResidentPermissions
  residentManagement?: ResidentManagementContext
}

const modeLabels = { hour: '允许 1 小时', always: '永久允许', revoke: '撤销授权' }
const subjectLabels = { resident: '分身', session: '会话' }

type GrantSubject = SessionGrants['subjects'][number] & { revokeOnly?: boolean }

function managementSessionFor(subject?: GrantSubject, owner?: string, context?: ResidentManagementContext) {
  if (!subject || !owner || !context?.onSetResidentManagement) return
  const agent = subject.kind === 'resident' ? context.residentAgents?.find(item => item.id === subject.id) : undefined
  const id = subject.kind === 'session' ? subject.id : agent?.activeSessionId
  const session = id && context.sessions.find(item => item.id === id)
  if (!session || (session.projectId ?? '') !== subject.projectId) return
  if (subject.revokeOnly) return session.ownerId === owner && session.residentManagement ? session : undefined
  if (session.residentAgentId !== agent?.id || (subject.kind === 'resident' && !agent)) return
  const eligible = canBindResident(session, context.canControlSession?.(session) ?? true, owner,
    context.machines.find(machine => machine.id === session.machineId),
    context.projects.find(project => project.id === session.projectId))
  return canChangeResidentManagement(session, eligible, owner, agent) ? session : undefined
}

export function SessionGrantsPanel({ api, projects, active, isAdmin, onOpenNavigation, onBusyChange, onSaveResidentPermissions, residentManagement }: Props) {
  const toast = useToast()
  const savedNotice = useId()
  const [data, setData] = useState<SessionGrants>()
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [selection, setSelection] = useState('')
  const [pending, setPending] = useState<SessionGrantChange>()
  const [editing, setEditing] = useState(false)
  const [resident, setResident] = useState<ResidentAgent>()
  const [managementTarget, setManagementTarget] = useState<Session>()
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [now, setNow] = useState(Date.now)
  const owner = api.currentUser?.id
  const canGrantPlatform = isAdmin && api.currentUser?.isSiteAdmin === true
  useEffect(() => {
    if (!active || !owner || api.hasLegacyCredential) return
    const request = new AbortController()
    setError('')
    setPending(undefined)
    setEditing(false)
    setResident(undefined)
    setManagementTarget(undefined)
    setData(undefined)
    void api.sessionGrants(request.signal).then(result => {
      if (!request.signal.aborted) {
        setData(result)
        const first = result.subjects[0]
        if (first) setSelection(current => current || grantTargetKey(first))
        setNow(Date.now())
      }
    }).catch(caught => {
      if (!request.signal.aborted) setError(errorMessage(caught))
    })
    return () => request.abort()
  }, [api, active, owner, revision])

  const subjects = useMemo<GrantSubject[]>(() => {
    if (!data || !owner || !residentManagement?.onSetResidentManagement) return data?.subjects ?? []
    // A session can stop qualifying for new grants while its owner can still revoke management.
    const listed = new Set(data.subjects.map(grantTargetKey))
    const activeResidents = new Set(residentManagement.residentAgents?.filter(item => listed.has('resident:' + item.id))
      .map(item => item.activeSessionId))
    const revokeOnly = residentManagement.sessions.filter(session => session.ownerId === owner && session.residentManagement &&
      !listed.has('session:' + session.id) && !activeResidents.has(session.id))
    return [...data.subjects, ...revokeOnly.map(session => ({
      kind: 'session' as const, id: session.id, name: session.title, projectId: session.projectId ?? '', revokeOnly: true,
    }))]
  }, [data, owner, residentManagement])
  const choices = useMemo(() => {
    const names = new Map(projects?.map(project => [project.id, project.name]))
    return subjects.map(item => {
      const place = item.projectId ? names.get(item.projectId) || item.projectId : '个人空间'
      return {
        value: grantTargetKey(item), label: item.name || item.id,
        description: `${subjectLabels[item.kind]} · ${place} · ${item.id.slice(-8)}${item.revokeOnly ? ' · 仅可撤销' : ''}`,
      }
    })
  }, [subjects, projects])
  const selectedIndex = selection ? choices.findIndex(item => item.value === selection) : 0
  const subject = subjects[selectedIndex]
  const managementSession = managementSessionFor(subject, owner, residentManagement)
  const choice = choices[selectedIndex]
  useEffect(() => {
    if (!active || !editing || !owner || subject?.kind !== 'resident') return
    const request = new AbortController()
    const scope = subject.projectId ? 'project' : 'personal'
    void api.listResidentAgents({ scope, projectId: subject.projectId }, request.signal).then(({ agents }) => {
      if (request.signal.aborted) return
      const agent = agents.find(item => item.id === subject.id && item.ownerId === owner && item.scope === scope &&
        (item.projectId ?? '') === subject.projectId && !item.restrictedAutomation)
      if (!agent || api.currentUser?.id !== owner) throw new Error('此分身不可编辑，请刷新权限清单。')
      setResident(agent)
    }).catch(caught => {
      if (request.signal.aborted) return
      setEditing(false)
      toast.error(errorMessage(caught))
    })
    return () => request.abort()
  }, [api, active, editing, owner, subject, toast])
  const grants = useMemo(() => (data?.grants ?? []).filter(item => item.kind === subject?.kind && item.id === subject.id &&
    (item.mode === 'always' || Date.parse(item.expiresAt!) > now)), [data, subject, now])
  useEffect(() => {
    if (!active) return
    let next = Infinity
    for (const grant of grants) if (grant.mode === 'hour' && grant.expiresAt) next = Math.min(next, Date.parse(grant.expiresAt))
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2_147_000_000, Math.max(0, next - Date.now()) + 1))
    return () => window.clearTimeout(timer)
  }, [active, grants])
  const capabilities = subject?.revokeOnly ? [] : data?.capabilities.filter(item =>
    (!item.platform || canGrantPlatform) && (!item.projectId || item.projectId === subject?.projectId)) ?? []
  const target = capabilities.find(item => item.id === pending?.capability)
  const presetGrant = (id: string) => grants.find(item => item.source !== 'grant' && item.capability === id)
  const directGrant = (id: string) => grants.find(item => item.source === 'grant' && item.capability === id)
  const fullAccess = canGrantPlatform && directGrant('platform.admin')
  const blocked = busy || !!pending || editing || !!managementTarget

  async function save() {
    if (!pending || busy || !subject || !target || grantTargetKey(pending) !== grantTargetKey(subject)) return
    if (!owner || api.currentUser?.id !== owner || api.hasLegacyCredential ||
      (target.platform && !api.currentUser.isSiteAdmin)) {
      setSaveError('账户权限已变化，请刷新后重试。')
      return
    }
    setBusy(true)
    onBusyChange(true)
    setSaveError('')
    try {
      await api.setSessionGrant(pending)
      setPending(undefined)
      toast.success(pending.mode === 'revoke' ? '已撤销授权' : '已更新权限', { id: savedNotice })
      setRevision(v => v + 1)
    } catch (caught) {
      setSaveError(errorMessage(caught))
    } finally {
      setBusy(false)
      onBusyChange(false)
    }
  }

  if (!active || !owner || api.hasLegacyCredential) return null
  return <main className="module-main configuration-workspace-main system-settings-canvas" aria-label="会话权限">
    <header className="system-settings-header">
      <div className="system-settings-header-left">
        <UIButton variant="ghost" size="icon-sm" className="module-context-toggle" aria-label="打开配置分类" onClick={onOpenNavigation}>
          <Menu size={16} aria-hidden="true" />
        </UIButton>
        <h1>会话权限</h1>
      </div>
      <Tooltip content="刷新权限清单">
        <UIButton variant="ghost" size="icon-sm" aria-label="刷新权限清单" disabled={blocked || (!data && !error)}
          onClick={() => setRevision(n => n + 1)}>
          <RefreshCw size={14} aria-hidden="true" />
        </UIButton>
      </Tooltip>
    </header>
    <div className="system-settings-scroll">
      <div className="system-settings-page">
        {error ? <Notice tone="error">{error} <UIButton variant="ghost" size="sm" onClick={() => setRevision(n => n + 1)}>重新加载</UIButton></Notice>
          : !data ? <Skeleton className="h-24 rounded-lg" aria-label="加载会话权限" />
          : !choices.length ? <Notice>还没有可授权的会话或分身。</Notice>
          : <>
            <div className="grid min-w-0 gap-2">
              <ChoicePicker label="授权对象" value={choice?.value ?? ''} options={choices} searchable
                className="w-full [&>.choice-picker-trigger]:w-full" placeholder="选择会话或分身"
                onChange={value => { toast.dismiss(savedNotice); setSelection(value) }} disabled={blocked} />
              {choice && <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{choice.description}</span>}
            </div>
            {subject && <section className="system-settings-section max-md:pb-12" aria-label="权限清单">
              <div className="system-settings-section-head">
                <div>
                  <h2>权限清单</h2>
                  <p>{subject.kind === 'resident' ? '权限跟随分身，切换对话后永久授权仍然有效。' : '仅对这条会话生效。'}</p>
                </div>
                {subject.kind === 'resident' && onSaveResidentPermissions && <UIButton size="sm" variant="outline"
                  disabled={blocked} onClick={() => { toast.dismiss(savedNotice); setEditing(true) }}>
                  {editing && !resident ? '读取中…' : '管理分身权限'}
                </UIButton>}
              </div>
              {managementSession && <div className="system-settings-group">
                <div className="system-settings-row" role="group" aria-label="分身管理">
                  <div className="system-settings-row-copy">
                    <strong className="text-[13px] font-medium">分身管理</strong>
                    <span className="[overflow-wrap:anywhere]">仅对「<bdi>{managementSession.title}</bdi>」生效，独立于全部平台权限。</span>
                  </div>
                  <div className="system-settings-row-control">
                    <UIButton size="sm" variant="outline" disabled={blocked} onClick={() => {
                      toast.dismiss(savedNotice)
                      setManagementTarget(managementSession)
                    }}>{managementSession.residentManagement ? '撤销分身管理权限' : '允许管理分身…'}</UIButton>
                  </div>
                </div>
              </div>}
              {fullAccess && <Notice tone="info">
                已授权全部平台权限。撤销单项授权不会限制当前权限。全部平台权限失效后，单独授予的权限仍按各自期限生效。
              </Notice>}
              {subject.revokeOnly ? null : !capabilities.length ? <Notice>当前没有可分配的权限。</Notice> :
                <div className="system-settings-group">{capabilities.map(capability => {
                  const direct = directGrant(capability.id)
                  const inherited = presetGrant(capability.id)
                  const grantor = direct?.delegatedBy && data.subjects.find(item => item.id === direct.delegatedBy)
                  const modes: SessionGrantChange['mode'][] = inherited ? [] :
                    !direct ? ['hour', 'always'] : direct.mode === 'hour' ? ['always'] : ['hour']
                  if (direct) modes.push('revoke')
                  return <div className="system-settings-row" key={capability.id} role="group" aria-label={capability.name}>
                    <div className="system-settings-row-copy">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-[13px] font-medium">{capability.name}</strong>
                        {capability.platform && <Badge variant="warning">平台级</Badge>}
                        {direct && <Badge variant="secondary">{direct.mode === 'always' ? '已永久授权' : `${time(direct.expiresAt!)} 到期`}</Badge>}
                      </div>
                      <span>{capability.description}</span>
                      {inherited && <span>{inherited.source === 'resident' ? '分身预设已授权' : '会话预设已授权 · 只读'}</span>}
                      {fullAccess && !inherited && !direct && <span>已包含在全部平台权限中</span>}
                      {direct?.delegatedBy && <span className="[overflow-wrap:anywhere]">转授来源 · {grantor && <><bdi>{grantor.name}</bdi> · </>}<bdi>{direct.delegatedBy}</bdi></span>}
                    </div>
                    {modes.length > 0 && <div className="system-settings-row-control flex-wrap">
                      {modes.map(mode => <UIButton key={mode} size="sm" variant={mode === 'revoke' ? 'ghost' : 'outline'}
                        disabled={blocked} onClick={() => {
                          toast.dismiss(savedNotice)
                          setSaveError('')
                          setPending({ kind: subject.kind, id: subject.id, capability: capability.id, mode })
                        }}>{modeLabels[mode]}</UIButton>)}
                    </div>}
                  </div>
                })}</div>}
            </section>}
          </>}
      </div>
    </div>
    {managementTarget && residentManagement?.onSetResidentManagement &&
      <ResidentManagementDialog session={managementTarget} current={managementSession} ownerId={owner}
        onSubmit={residentManagement.onSetResidentManagement} onClose={() => setManagementTarget(undefined)} />}
    {editing && resident && subject?.kind === 'resident' && resident.id === subject.id && onSaveResidentPermissions &&
      <ResidentAgentModal permissionsOnly api={api} editingAgent={resident} scope={resident.scope} projectId={resident.projectId}
        projectName={projects?.find(project => project.id === resident.projectId)?.name}
        machines={[]} siblingAgents={[]} onClose={() => { setResident(undefined); setEditing(false) }}
        onSubmit={async (input, id) => {
          if (!id || id !== subject.id || api.hasLegacyCredential || api.currentUser?.id !== resident.ownerId || resident.restrictedAutomation) {
            throw new Error('此分身不可编辑，请刷新权限清单。')
          }
          onBusyChange(true)
          try {
            await onSaveResidentPermissions(input, id)
            setRevision(value => value + 1)
          } finally {
            onBusyChange(false)
          }
        }} />}
    {pending && choice && target && <ConfirmDialog title={pending.mode === 'revoke' ? '撤销授权？' : '确认授权？'}
      variant={pending.mode === 'revoke' ? 'danger' : 'primary'} busy={busy} error={saveError}
      confirmLabel={pending.mode === 'revoke' ? '确认撤销' : '确认授权'} onCancel={() => setPending(undefined)} onConfirm={save}>
      <div className="grid gap-2 text-[13px] [overflow-wrap:anywhere]">
        <strong><bdi>{choice.label}</bdi> · {choice.description}</strong>
        <p>{target.platform && target.id !== 'platform.admin' && '平台级权限 · '}{target.name} · {modeLabels[pending.mode]}</p>
        {target.id === 'platform.admin' ? <Notice tone="warning">
          {pending.mode !== 'revoke' && '将获得清单内的全部权限，包括向其他会话和分身转授权。可修改系统设置、更新设备，并对外发送消息。'}
          撤销或缩短这项授权后，由它转授的下级权限也会失效。
        </Notice> : <p className="text-muted-foreground">{target.description}</p>}
        {pending.mode === 'always' && <p>授权将持续到你主动撤销{pending.kind === 'resident' ? '，分身切换对话后仍有效' : '，仅对这条会话生效'}。</p>}
        {pending.mode === 'hour' && pending.kind === 'resident' && <p>这里的 1 小时授权跟随分身，期间切换对话仍有效。在对话中批准 1 小时只对当时的会话生效。</p>}
        {pending.mode === 'hour' && directGrant(target.id)?.mode === 'always' && <p>这将替换现有永久授权，1 小时后失效。</p>}
        {pending.mode === 'revoke' && presetGrant(target.id) && <p>撤销后，{subjectLabels[pending.kind]}原有的授权仍然有效。</p>}
        {fullAccess && target.id !== 'platform.admin' && <p>
          全部平台权限仍生效时，修改单项授权不会限制这项能力。
          {pending.mode !== 'revoke' && '全部平台权限失效后，单独授予的权限仍按各自期限生效。'}
        </p>}
      </div>
    </ConfirmDialog>}
  </main>
}
