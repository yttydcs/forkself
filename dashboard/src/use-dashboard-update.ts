import { useEffect, type RefObject } from 'react'
import { useToast } from './toast'

const POLL_MS = 5 * 60_000
const MIN_CHECK_GAP_MS = 30_000
const NOTICE_ID = 'dashboard-update'

function buildIdentity(value: unknown) {
  if (!value || typeof value !== 'object' || !('version' in value)) return null
  const version = typeof value.version === 'string' ? value.version.trim() : ''
  const commit = 'commit' in value ? value.commit : undefined
  if (!version || (commit !== undefined && typeof commit !== 'string')) return null
  const revision = commit?.trim() || ''
  if (version === 'dev' && !revision) return null
  return { version, revision }
}

function reloadPage() {
  window.location.reload()
}

export function useDashboardUpdate(enabled: boolean, unsaved: RefObject<boolean>, reload = reloadPage) {
  const toast = useToast()
  useEffect(() => {
    const current = buildIdentity({ version: import.meta.env.VITE_APP_VERSION, commit: import.meta.env.VITE_APP_COMMIT })
    if (!enabled || !current) return

    let lastCheck = -Infinity
    let notified = ''
    let pending: AbortController | null = null

    function showNotice(message: string) {
      toast.info(message, {
        id: NOTICE_ID,
        duration: 0,
        dismissLabel: '稍后',
        action: {
          label: '刷新页面',
          onClick: () => {
            if (unsaved.current) return showNotice('有未保存的内容，请先保存再刷新。')
            if (!navigator.onLine) return showNotice('网络已断开，请恢复连接后再刷新。')
            reload()
          },
        },
      })
    }

    const check = async () => {
      if (pending || document.hidden || !navigator.onLine || Date.now() - lastCheck < MIN_CHECK_GAP_MS) return
      lastCheck = Date.now()
      const controller = new AbortController()
      pending = controller
      const timeout = window.setTimeout(() => controller.abort(), 10_000)
      try {
        // The static dashboard can be deployed independently of the Controller.
        const response = await fetch('/version.json', { cache: 'no-store', credentials: 'omit', signal: controller.signal })
        if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return
        const latest = buildIdentity(await response.json())
        if (controller.signal.aborted || !latest) return
        const changedCommit = current.revision && latest.revision && latest.revision !== current.revision
        if (latest.version === current.version && !changedCommit) {
          if (notified) toast.dismiss(NOTICE_ID)
          notified = ''
          return
        }
        const key = JSON.stringify(latest)
        if (key === notified) return
        notified = key
        showNotice('工作台有新版本')
      } catch (error) {
        if (!controller.signal.aborted) console.debug('工作台版本检查失败', error)
      } finally {
        window.clearTimeout(timeout)
        pending = null
      }
    }

    const first = window.setTimeout(check, 0)
    const poll = window.setInterval(check, POLL_MS)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    window.addEventListener('online', check)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(poll)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('online', check)
      pending?.abort()
      if (notified) toast.dismiss(NOTICE_ID)
    }
  }, [enabled, reload, toast, unsaved])
}
