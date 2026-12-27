import { useState } from 'react'
import type { RefObject } from 'react'
import { Bot, Braces, FileText, Puzzle, Search, ShieldCheck, SlidersHorizontal, UserRound, Workflow } from 'lucide-react'
import { matchesCloudSkill } from './cloud-skill-contract'
import type { CloudSkillSummary } from './cloud-skill-contract'
import { ConfigurationIcon } from './configuration-icon'
import { NavTree, NavTreeItem } from './nav-tree'
import { configurationCategories, configurationCategory, configurationCategoryLabels } from './resource-contract'
import type { Configuration, ConfigurationCategory } from './resource-contract'
import { RailSearch } from './section-rail'

export type ConfigurationView = { kind: 'category'; category: ConfigurationCategory } | { kind: 'configuration'; category: ConfigurationCategory; id: string }
export type ConfigurationTreeSelection = ConfigurationView | { kind: 'automation' } | { kind: 'session-grants' } | { kind: 'variables' } | { kind: 'subscriptions' } | { kind: 'system' } | { kind: 'plugins' }
type Props = {
  entries: readonly Configuration[]
  cloudSkills?: readonly CloudSkillSummary[]
  selection: ConfigurationTreeSelection
  filter: string
  onFilterChange: (value: string) => void
  expanded: ReadonlySet<ConfigurationCategory>
  onExpandedChange: (category: ConfigurationCategory, expanded: boolean) => void
  onSelect: (selection: ConfigurationTreeSelection) => void
  disabled?: boolean
  includeAutomation?: boolean
  includeSessionGrants?: boolean
  includeVariables?: boolean
  includeSubscriptions?: boolean
  includeSystem?: boolean
  pluginTypeNames?: readonly string[]
  searchInputRef?: RefObject<HTMLInputElement | null>
}

const HARNESS_GROUP_KEY = 'group:harness-configs'
const HARNESS_GROUP_LABEL = 'Harness 配置'

export function ConfigurationCollapsedRail({
  selection,
  onSelect,
  onExpandSearch,
  disabled = false,
  includeAutomation = true,
  includeSessionGrants = false,
  includeVariables = true,
  includeSubscriptions = true,
  includeSystem = false,
}: {
  selection: ConfigurationTreeSelection
  onSelect: (selection: ConfigurationTreeSelection) => void
  onExpandSearch?: () => void
  disabled?: boolean
  includeAutomation?: boolean
  includeSessionGrants?: boolean
  includeVariables?: boolean
  includeSubscriptions?: boolean
  includeSystem?: boolean
}) {
  return (
    <>
      {onExpandSearch ? (
        <>
          <button
            type="button"
            className="rail-collapsed-icon"
            aria-label="展开并搜索配置"
            disabled={disabled}
            onClick={onExpandSearch}
          >
            <Search size={16} aria-hidden="true" />
          </button>
          <div className="rail-collapsed-divider" aria-hidden="true" />
        </>
      ) : null}
      {configurationCategories.map((category) => {
        const label = configurationCategoryLabels[category]
        const active = (selection.kind === 'category' || selection.kind === 'configuration') && selection.category === category
        return (
          <button
            key={category}
            type="button"
            className={`rail-collapsed-icon${active ? ' resource-selected' : ''}`}
            aria-label={label}
            aria-current={active ? 'page' : undefined}
            disabled={disabled}
            onClick={() => onSelect({ kind: 'category', category })}
          >
            <ConfigurationIcon category={category} size={16} />
          </button>
        )
      })}
      {includeAutomation || includeSessionGrants || includeVariables || includeSubscriptions || includeSystem ? <div className="rail-collapsed-divider" aria-hidden="true" /> : null}
      {includeAutomation ? (
        <button
          type="button"
          className={`rail-collapsed-icon${selection.kind === 'automation' ? ' resource-selected' : ''}`}
          aria-label="岗位配置"
          aria-current={selection.kind === 'automation' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => onSelect({ kind: 'automation' })}
        >
          <Workflow size={16} aria-hidden="true" />
        </button>
      ) : null}
      {includeSessionGrants ? (
        <button
          type="button"
          className={`rail-collapsed-icon${selection.kind === 'session-grants' ? ' resource-selected' : ''}`}
          aria-label="会话权限"
          aria-current={selection.kind === 'session-grants' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => onSelect({ kind: 'session-grants' })}
        >
          <ShieldCheck size={16} aria-hidden="true" />
        </button>
      ) : null}
      {includeVariables ? (
        <button
          type="button"
          className={`rail-collapsed-icon${selection.kind === 'variables' ? ' resource-selected' : ''}`}
          aria-label="变量"
          aria-current={selection.kind === 'variables' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => onSelect({ kind: 'variables' })}
        >
          <Braces size={16} aria-hidden="true" />
        </button>
      ) : null}
      {includeSubscriptions ? (
        <button
          type="button"
          className={`rail-collapsed-icon${selection.kind === 'subscriptions' ? ' resource-selected' : ''}`}
          aria-label="订阅账号"
          aria-current={selection.kind === 'subscriptions' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => onSelect({ kind: 'subscriptions' })}
        >
          <UserRound size={16} aria-hidden="true" />
        </button>
      ) : null}
      {includeSystem ? (
        <button
          type="button"
          className={`rail-collapsed-icon${selection.kind === 'system' ? ' resource-selected' : ''}`}
          aria-label="系统设置"
          aria-current={selection.kind === 'system' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => onSelect({ kind: 'system' })}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
        </button>
      ) : null}
      {includeSystem ? (
        <button
          type="button"
          className={`rail-collapsed-icon${selection.kind === 'plugins' ? ' resource-selected' : ''}`}
          aria-label="插件"
          aria-current={selection.kind === 'plugins' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => onSelect({ kind: 'plugins' })}
        >
          <Puzzle size={16} aria-hidden="true" />
        </button>
      ) : null}
    </>
  )
}

export function ConfigurationTree({
  entries,
  cloudSkills,
  selection,
  filter,
  onFilterChange,
  expanded,
  onExpandedChange,
  onSelect,
  disabled = false,
  includeAutomation = true,
  includeSessionGrants = false,
  includeVariables = true,
  includeSubscriptions = true,
  includeSystem = false,
  pluginTypeNames,
  searchInputRef,
}: Props) {
  const [harnessGroupExpanded, setHarnessGroupExpanded] = useState(true)
  const query = filter.trim().toLowerCase()
  const harnessRootMatches = Boolean(query) && ['harness', 'harness 配置', 'harness配置'].some(term => term.includes(query))
  const groups = configurationCategories.map(category => {
    const label = configurationCategoryLabels[category].toLowerCase()
    const aliasMatch = category === 'harness' && 'harness'.includes(query)
    const rootMatches = harnessRootMatches || label.includes(query) || aliasMatch
    const children = cloudSkills && category === 'skill'
      ? cloudSkills.filter(entry => matchesCloudSkill(entry, query))
      : entries.filter(entry => configurationCategory(entry) === category && (!query || rootMatches || `${entry.name} ${entry.filename}`.toLowerCase().includes(query)))
    return { category, children, visible: !query || rootMatches || children.length > 0, open: Boolean(query && children.length > 0) || expanded.has(category) }
  }).filter(group => group.visible)
  const harnessGroupOpen = Boolean(query) || harnessGroupExpanded
  const showAutomation = includeAutomation && (!query || ['岗位配置', '岗位', 'profile'].some(term => term.includes(query)))
  const showSessionGrants = includeSessionGrants && (!query || ['会话权限', '分身授权', '权限管理', 'session'].some(term => term.includes(query)))
  const showVariables = includeVariables && (!query || ['配置变量', '变量', '密钥', '模板', 'var', 'secret'].some(term => term.includes(query)))
  const showSubscriptions = includeSubscriptions && (!query || ['订阅账号', '原生账号', '账号', '账号池'].some(term => term.includes(query)))
  const showSystem = includeSystem && (!query || ['系统设置', '系统', 'node', 'ota', '更新', '版本', '发布包', '镜像', 'system'].some(term => term.includes(query)))
  const showPlugins = includeSystem && (!query || '插件'.includes(query) || 'plugins'.includes(query)
    || pluginTypeNames?.some(name => `${name}插件`.toLowerCase().includes(query)))
  const hasVisible = groups.length > 0 || showAutomation || showSessionGrants || showVariables || showSubscriptions || showSystem || showPlugins

  return (
    <div className="configuration-tree-navigation">
      <RailSearch
        ariaLabel="搜索配置"
        placeholder="搜索配置…"
        value={filter}
        onChange={onFilterChange}
        inputRef={searchInputRef}
      />
      <NavTree label="配置树" semantics="tree" disabled={disabled}>
        {groups.length > 0 ? (
          <NavTreeItem
            nodeKey={HARNESS_GROUP_KEY}
            emphasis="root"
            label={HARNESS_GROUP_LABEL}
            ariaLabel={HARNESS_GROUP_LABEL}
            icon={<Bot size={15} aria-hidden="true" />}
            expandable
            expanded={harnessGroupOpen}
            expandToggleDisabled={Boolean(query)}
            expandLabel={harnessGroupOpen ? `收起${HARNESS_GROUP_LABEL}` : `展开${HARNESS_GROUP_LABEL}`}
            onToggle={() => setHarnessGroupExpanded(open => !open)}
          >
            {groups.map(group => {
              const label = configurationCategoryLabels[group.category]
              return (
                <NavTreeItem
                  key={group.category}
                  nodeKey={`category:${group.category}`}
                  emphasis="root"
                  label={label}
                  ariaLabel={label}
                  icon={<ConfigurationIcon category={group.category} size={15} />}
                  selected={selection.kind === 'category' && selection.category === group.category}
                  expandable
                  expanded={group.open}
                  expandToggleDisabled={Boolean(query)}
                  expandLabel={group.open ? `收起${label}` : `展开${label}`}
                  onToggle={() => onExpandedChange(group.category, !group.open)}
                  onSelect={() => {
                    onExpandedChange(group.category, true)
                    onSelect({ kind: 'category', category: group.category })
                  }}
                >
                  {group.children.map(entry => (
                    <NavTreeItem
                      key={entry.id}
                      nodeKey={`entry:${entry.id}`}
                      label={entry.name}
                      icon={<FileText size={14} aria-hidden="true" />}
                      meta={'scope' in entry && entry.scope === 'project' ? <span className="nav-tree-count">项目</span> : undefined}
                      selected={selection.kind === 'configuration' && selection.category === group.category && selection.id === entry.id}
                      onSelect={() => onSelect({ kind: 'configuration', category: group.category, id: entry.id })}
                    />
                  ))}
                </NavTreeItem>
              )
            })}
          </NavTreeItem>
        ) : null}
        {showAutomation ? (
          <NavTreeItem
            className="configuration-tree-section"
            nodeKey="automation"
            label="岗位配置"
            icon={<Workflow size={15} aria-hidden="true" />}
            selected={selection.kind === 'automation'}
            onSelect={() => onSelect({ kind: 'automation' })}
          />
        ) : null}
        {showSessionGrants ? (
          <NavTreeItem
            className="configuration-tree-section"
            nodeKey="session-grants"
            label="会话权限"
            icon={<ShieldCheck size={15} aria-hidden="true" />}
            selected={selection.kind === 'session-grants'}
            onSelect={() => onSelect({ kind: 'session-grants' })}
          />
        ) : null}
        {showVariables ? (
          <NavTreeItem
            className="configuration-tree-section"
            nodeKey="variables"
            label="变量"
            icon={<Braces size={15} aria-hidden="true" />}
            selected={selection.kind === 'variables'}
            onSelect={() => onSelect({ kind: 'variables' })}
          />
        ) : null}
        {showSubscriptions ? (
          <NavTreeItem
            nodeKey="subscriptions"
            label="订阅账号"
            icon={<UserRound size={15} aria-hidden="true" />}
            selected={selection.kind === 'subscriptions'}
            onSelect={() => onSelect({ kind: 'subscriptions' })}
          />
        ) : null}
        {showSystem ? (
          <NavTreeItem
            className="configuration-tree-section"
            nodeKey="system"
            label="系统设置"
            icon={<SlidersHorizontal size={15} aria-hidden="true" />}
            selected={selection.kind === 'system'}
            onSelect={() => onSelect({ kind: 'system' })}
          />
        ) : null}
        {showPlugins ? (
          <NavTreeItem
            className="configuration-tree-section"
            nodeKey="plugins"
            label="插件"
            icon={<Puzzle size={15} aria-hidden="true" />}
            selected={selection.kind === 'plugins'}
            onSelect={() => onSelect({ kind: 'plugins' })}
          />
        ) : null}
      </NavTree>
      {!hasVisible ? <p className="rail-hint">没有匹配的配置。</p> : null}
    </div>
  )
}
