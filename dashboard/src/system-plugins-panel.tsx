import { useState } from 'react'
import { Menu } from 'lucide-react'
import { SearchInput, UIButton } from '@/components/ui'
import { builtinPluginGroups, filterPluginGroups } from './plugin-catalog'
import './system-settings-panel.css'
import './system-plugins-panel.css'

export function SystemPluginsPanel({ onOpenNavigation }: { onOpenNavigation: () => void }) {
  const [filter, setFilter] = useState('')
  const groups = filterPluginGroups(builtinPluginGroups, filter)

  return (
    <main className="module-main configuration-workspace-main system-settings-canvas" aria-label="插件">
      <header className="system-settings-header system-plugins-header">
        <div className="system-settings-header-left">
          <UIButton
            variant="ghost"
            size="icon-sm"
            className="module-context-toggle"
            aria-label="打开配置分类"
            onClick={onOpenNavigation}
          >
            <Menu size={16} aria-hidden="true" />
          </UIButton>
          <h1>插件</h1>
        </div>
        <SearchInput
          className="system-plugins-search"
          ariaLabel="搜索插件"
          placeholder="搜索插件或类型"
          value={filter}
          onChange={setFilter}
        />
      </header>

      <div className="system-settings-scroll system-plugins-scroll">
        <div className="system-settings-page system-plugins-page">
          {groups.map(group => (
            <section
              className="system-plugins-section"
              key={group.id}
              aria-label={group.name}
            >
              <div className="system-plugins-section-head">
                <h2 className="system-plugins-section-title">{group.name}</h2>
                <span className="system-plugins-section-count" aria-hidden="true">
                  {group.entries.length}
                </span>
                {group.originLabel && <span className="system-plugins-origin">{group.originLabel}</span>}
              </div>

              <div className="system-plugins-grid">
                {group.entries.map(({ id, name, icon: Icon, tone, description, detail }) => (
                  <div
                    className="system-plugin-card"
                    key={id}
                    role="group"
                    aria-label={name}
                  >
                    <div className="system-plugin-card-body">
                      <span
                        className="system-plugin-card-icon"
                        data-tone={tone}
                        aria-hidden="true"
                      >
                        <Icon size={16} strokeWidth={1.85} />
                      </span>
                      <div className="system-plugin-card-copy">
                        <strong className="system-plugin-card-title">{name}</strong>
                        {description && (
                          <p className="system-plugin-card-desc">{description}</p>
                        )}
                      </div>
                    </div>

                    {detail && (
                      <div className="system-plugin-card-meta">
                        {group.detailLabel && (
                          <span className="system-plugin-card-meta-label">
                            {group.detailLabel}
                          </span>
                        )}
                        <span className="system-plugin-card-meta-value">{detail}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ))}

          {!groups.length && (
            <p className="system-plugins-empty" role="status">
              没有匹配的插件
            </p>
          )}
        </div>
      </div>
    </main>
  )
}
