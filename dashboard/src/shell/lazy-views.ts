import { lazyRetryable } from '@/lazy-boundary'

export const WorkOverview = lazyRetryable(() =>
  import('@/work-overview').then((m) => ({ default: m.WorkOverview })),
)

export const WorkUsage = lazyRetryable(() =>
  import('@/work-usage').then((m) => ({ default: m.WorkUsage })),
)

export const AccountTokensPanel = lazyRetryable(() =>
  import('@/account-tokens-panel').then((m) => ({ default: m.AccountTokensPanel })),
)
export const ConfigurationWorkspace = lazyRetryable(() =>
  import('@/configuration-workspace').then((m) => ({ default: m.ConfigurationWorkspace })),
)
export const DeviceWorkspace = lazyRetryable(() =>
  import('@/device-workspace').then((m) => ({ default: m.DeviceWorkspace })),
)
export const ScriptsWorkspace = lazyRetryable(() =>
  import('@/scripts-workspace').then((m) => ({ default: m.ScriptsWorkspace })),
)
export const ScriptRunPane = lazyRetryable(() =>
  import('@/script-run-console').then((m) => ({ default: m.ScriptRunPane })),
)
export const MemorySplitPane = lazyRetryable(() =>
  import('@/workspace-resource-panes').then((m) => ({ default: m.MemorySplitPane })),
)
export const TableSplitPane = lazyRetryable(() =>
  import('@/workspace-resource-panes').then((m) => ({ default: m.TableSplitPane })),
)
export const MachineView = lazyRetryable(() =>
  import('@/machine-view').then((m) => ({ default: m.MachineView })),
)
export const MemoryWorkspace = lazyRetryable(() =>
  import('@/memory-workspace').then((m) => ({ default: m.MemoryWorkspace })),
)
export const ProjectView = lazyRetryable(() =>
  import('@/project-view').then((m) => ({ default: m.ProjectView })),
)
export const CreateProjectModal = lazyRetryable(() =>
  import('@/project-view').then((m) => ({ default: m.CreateProjectModal })),
)
export const AcceptInviteModal = lazyRetryable(() =>
  import('@/project-view').then((m) => ({ default: m.AcceptInviteModal })),
)
export const RemoteSessionPane = lazyRetryable(() =>
  import('@/remote-session-pane').then((m) => ({ default: m.RemoteSessionPane })),
)
