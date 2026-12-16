import { Database, FileCode2, LayoutDashboard, Monitor, SlidersHorizontal, UserRound } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import { memo, useId } from 'react'
import type { User } from './types'
import { BrandMark } from './brand-mark'
import { UserAvatar, isSafeAvatarUrl } from './user-avatar'
import { Button } from './ui'
import './primary-navigation.css'

export type PrimarySection = 'workspace' | 'scripts' | 'information' | 'configuration' | 'devices' | 'account'
export const primarySections = [
  { id: 'workspace', label: '工作区', icon: LayoutDashboard },
  { id: 'scripts', label: '脚本', icon: FileCode2 },
  { id: 'information', label: '信息', icon: Database },
  { id: 'configuration', label: '配置', icon: SlidersHorizontal },
  { id: 'devices', label: '设备', icon: Monitor },
  { id: 'account', label: '账户', icon: UserRound },
] as const

export const PrimaryNavigation = memo(function PrimaryNavigation({
  section,
  user,
  unread = false,
  scriptsDirty = false,
  configurationDirty = false,
  informationDirty = false,
  deviceDirty = false,
  onSelect,
}: {
  section: PrimarySection
  user?: User
  unread?: boolean
  scriptsDirty?: boolean
  configurationDirty?: boolean
  informationDirty?: boolean
  deviceDirty?: boolean
  onSelect: (section: PrimarySection) => void
}) {
  const unreadId = useId()
  const scriptsDraftId = useId()
  const configDraftId = useId()
  const infoDraftId = useId()
  const deviceDraftId = useId()

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const offset = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? primarySections.length - 1 : offset ? (index + offset + primarySections.length) % primarySections.length : null
    if (next === null) return
    event.preventDefault()
    event.currentTarget.closest('nav')?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus()
  }

  function describedBy(id: PrimarySection): string | undefined {
    if (id === 'workspace' && unread) return unreadId
    if (id === 'scripts' && scriptsDirty) return scriptsDraftId
    if (id === 'configuration' && configurationDirty) return configDraftId
    if (id === 'information' && informationDirty) return infoDraftId
    if (id === 'devices' && deviceDirty) return deviceDraftId
    return undefined
  }

  const appVersion = import.meta.env.VITE_APP_VERSION?.trim() || ''
  const appChannel = import.meta.env.VITE_APP_CHANNEL?.trim() || ''
  const brandTooltip = appVersion
    ? `AI Builder · ${appVersion}${appChannel ? ` (${appChannel})` : ''}`
    : 'AI Builder · Agent Workspace'

  return (
    <nav className="primary-navigation" aria-label="主导航" data-app-version={appVersion || 'dev'} data-app-channel={appChannel || 'dev'}>
      <span className="primary-mark" role="img" aria-label={brandTooltip}><BrandMark size={30} /></span>
      {primarySections.map(({ id, label, icon: Icon }, index) => (
        <Button
          key={id}
          variant="quiet"
          className={`primary-navigation-item${section === id ? ' primary-navigation-active' : ''}`}
          aria-label={label}
          aria-describedby={describedBy(id)}
          aria-current={section === id ? 'page' : undefined}
          onClick={() => onSelect(id)}
          onKeyDown={(event) => navigate(event, index)}
        >
          {id === 'account' && isSafeAvatarUrl(user?.avatar) ? (
            <UserAvatar user={user} size={26} className="primary-nav-avatar" />
          ) : (
            <Icon size={24} strokeWidth={1.6} aria-hidden="true" />
          )}
          <span>{label}</span>
          {id === 'workspace' && unread ? <><i className="primary-unread-dot" aria-hidden="true" /><span id={unreadId} className="sr-only">有未读结果</span></> : null}
          {id === 'scripts' && scriptsDirty ? <><i className="primary-draft-dot" aria-hidden="true" /><span id={scriptsDraftId} className="sr-only">有未保存的脚本编辑</span></> : null}
          {id === 'configuration' && configurationDirty ? <><i className="primary-draft-dot" aria-hidden="true" /><span id={configDraftId} className="sr-only">有未保存修改或未完成同步</span></> : null}
          {id === 'information' && informationDirty ? <><i className="primary-draft-dot" aria-hidden="true" /><span id={infoDraftId} className="sr-only">有未保存的信息编辑</span></> : null}
          {id === 'devices' && deviceDirty ? <><i className="primary-draft-dot" aria-hidden="true" /><span id={deviceDraftId} className="sr-only">有未保存的设备配置</span></> : null}
        </Button>
      ))}
    </nav>
  )
})
