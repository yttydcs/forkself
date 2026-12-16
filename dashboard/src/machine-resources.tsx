import { useEffect, useState } from 'react'
import { Pencil } from 'lucide-react'
import type { Machine } from './types'
import { Button, Tooltip } from './ui'
import './machine-resources.css'

export function memorySize(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  const index = bytes ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1) : 0
  return `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(bytes / 1024 ** index)} ${units[index]}`
}

export function MachineResourcesDetails({ machine, currentUserId, isLegacy = false, onEditCapacity }: { machine: Machine; currentUserId?: string; isLegacy?: boolean; onEditCapacity?: (machine: Machine) => void }) {
  const resources = machine.resources
  const online = machine.online && !machine.revoked
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setNow(Date.now())
    if (!resources || !online) return
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [resources, online])

  const sampled = resources ? Date.parse(resources.sampledAt) : NaN
  const age = now - sampled
  const stale = !online || age > 60_000
  const clockSkew = age < -60_000
  const sampleNotice = !resources
    ? null
    : !online
      ? '离线快照'
      : !Number.isFinite(sampled)
        ? '时间未知'
        : clockSkew
          ? '时间待校准'
          : stale
            ? '数据已过期'
            : null
  const owner = !isLegacy && Boolean(currentUserId && machine.ownerId === currentUserId)
  const editable = owner && online && machine.machineSettings === true && Boolean(onEditCapacity)
  const cpuModel = resources?.cpuModel?.trim()
  const cpuCount = resources?.logicalCpuCount

  const capacityEditHint = !machine.machineSettings
    ? '升级 Node 后可调整'
    : !online
      ? '机器上线后可调整'
      : '编辑会话并发上限'

  return (
    <section className="machine-section" aria-label="系统资源">
      <div className="machine-section-head">
        <h3>系统资源</h3>
        {sampleNotice ? <span className="machine-section-meta">{sampleNotice}</span> : null}
      </div>
      <div className="machine-card-panel">
        <dl className="machine-kv-list">
          <div className="machine-kv-row">
            <dt>CPU</dt>
            <dd>
              {cpuModel && cpuCount !== undefined ? (
                <>{cpuModel}<span className="machine-resource-secondary">{cpuCount} 逻辑核</span></>
              ) : cpuModel ? (
                cpuModel
              ) : cpuCount !== undefined ? (
                `${cpuCount} 逻辑核`
              ) : (
                '未上报'
              )}
            </dd>
          </div>
          <div className="machine-kv-row">
            <dt>内存</dt>
            <dd>
              {resources?.totalMemoryBytes === undefined ? '未上报' : (
                <>
                  {memorySize(resources.totalMemoryBytes)} 总量
                  <span className="machine-resource-secondary">
                    {resources.availableMemoryBytes === undefined ? '可用未上报' : `${memorySize(resources.availableMemoryBytes)} 可用`}
                  </span>
                </>
              )}
            </dd>
          </div>
          <div className="machine-kv-row machine-capacity-row">
            <dt>会话并发上限</dt>
            <dd className="machine-capacity-value">
              <span>{machine.capacity}</span>
              {owner && onEditCapacity ? (
                <Tooltip content={capacityEditHint}>
                  <Button
                    variant="quiet"
                    className="icon-button"
                    aria-label="编辑会话并发上限"
                    disabled={!editable}
                    onClick={() => onEditCapacity(machine)}
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </Button>
                </Tooltip>
              ) : null}
              {owner && machine.machineSettings !== true ? (
                <span className="machine-resource-secondary">升级 Node 后可调整并发上限。</span>
              ) : null}
            </dd>
          </div>
        </dl>
      </div>
    </section>
  )
}
