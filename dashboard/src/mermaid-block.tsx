import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Check, Code2, Copy, Workflow } from 'lucide-react'
import { hasExternalMermaidImage, normalizeMermaidFallback } from './mermaid-normalize'
import { Tooltip } from './ui'

type MermaidApi = (typeof import('mermaid'))['default']
type MermaidRenderResult = { svg: string; repaired: boolean }

let mermaidLoader: Promise<MermaidApi> | null = null
let renderQueue: Promise<void> = Promise.resolve()
let renderSeq = 0

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid').then((mod) => mod.default)
  }
  return mermaidLoader
}

function cleanupMermaidArtifacts(renderId: string) {
  if (typeof document === 'undefined') return
  document.getElementById(renderId)?.remove()
  document.getElementById(`d${renderId}`)?.remove()
}

function renderMermaidSvg(
  source: string,
  isDark: boolean,
  isCancelled: () => boolean,
): Promise<MermaidRenderResult | null> {
  const task = renderQueue.then(async (): Promise<MermaidRenderResult | null> => {
    if (isCancelled()) return null
    const mermaid = await loadMermaid()
    if (isCancelled()) return null
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'themeCSS'],
      theme: isDark ? 'dark' : 'neutral',
      fontFamily: 'inherit',
      suppressErrorRendering: true,
    })

    const renderId = `aib_mmd_${++renderSeq}`
    try {
      const { svg } = await mermaid.render(renderId, source)
      return { svg, repaired: false }
    } catch (primaryError) {
      cleanupMermaidArtifacts(renderId)
      if (isCancelled()) return null
      const normalized = normalizeMermaidFallback(source)
      if (!normalized || hasExternalMermaidImage(normalized)) {
        throw primaryError
      }
      const retryId = `aib_mmd_${++renderSeq}`
      try {
        const { svg } = await mermaid.render(retryId, normalized)
        return { svg, repaired: true }
      } finally {
        cleanupMermaidArtifacts(retryId)
      }
    } finally {
      cleanupMermaidArtifacts(renderId)
    }
  })
  renderQueue = task.then(() => undefined, () => undefined)
  return task
}

function useDarkTheme(): boolean {
  const [dark, setDark] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark'),
  )
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const root = document.documentElement
    const update = () => setDark(root.classList.contains('dark'))
    update()
    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])
  return dark
}

export function MermaidBlock({ source, children }: { source: string; children: ReactNode }) {
  const trimmed = source.trim()
  const isDark = useDarkTheme()
  const [mode, setMode] = useState<'diagram' | 'code'>('diagram')
  const [rendered, setRendered] = useState<{ source: string; dark: boolean; svg: string; repaired: boolean } | null>(null)
  const [failed, setFailed] = useState<{ source: string; dark: boolean } | null>(null)
  const [copied, setCopied] = useState<{ source: string; result: 'success' | 'error' } | null>(null)
  const copyResult = copied?.source === source ? copied.result : undefined

  const blockedExternalImage = hasExternalMermaidImage(trimmed)
  const hasMatchingRender = !blockedExternalImage && rendered !== null && rendered.source === trimmed && rendered.dark === isDark
  const renderError = blockedExternalImage || (failed !== null && failed.source === trimmed && failed.dark === isDark)

  useEffect(() => {
    if (!trimmed || mode !== 'diagram' || hasMatchingRender || blockedExternalImage) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void renderMermaidSvg(trimmed, isDark, () => cancelled)
        .then((result) => {
          if (cancelled || result === null) return
          setRendered({ source: trimmed, dark: isDark, svg: result.svg, repaired: result.repaired })
          setFailed(null)
        })
        .catch(() => {
          if (cancelled) return
          setRendered((current) => (current?.source === trimmed && current.dark === isDark ? null : current))
          setFailed({ source: trimmed, dark: isDark })
        })
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [trimmed, isDark, mode, hasMatchingRender, blockedExternalImage])

  async function copy() {
    try {
      await navigator.clipboard.writeText(source)
      setCopied({ source, result: 'success' })
    } catch {
      setCopied({ source, result: 'error' })
    }
  }

  const showDiagram = mode === 'diagram' && hasMatchingRender

  return (
    <div className="markdown-code-block markdown-mermaid-block">
      <div className="markdown-code-heading">
        <span>Mermaid 图表</span>
        <div className="markdown-mermaid-actions">
          {renderError ? (
            <span className="markdown-mermaid-status" role="status">语法无法解析，已显示源码</span>
          ) : (
            <>
              {showDiagram && rendered.repaired ? (
                <span className="markdown-mermaid-status">已自动兼容语法</span>
              ) : null}
              <Tooltip content={mode === 'diagram' ? '查看源码' : '查看图表'}>
                <button
                  type="button"
                  className="markdown-mermaid-toggle"
                  aria-label={mode === 'diagram' ? '切换为代码' : '切换为图表'}
                  onClick={() => setMode((current) => (current === 'diagram' ? 'code' : 'diagram'))}
                >
                  {mode === 'diagram' ? <Code2 size={12} aria-hidden="true" /> : <Workflow size={12} aria-hidden="true" />}
                  <span>{mode === 'diagram' ? '代码' : '图表'}</span>
                </button>
              </Tooltip>
            </>
          )}
          <Tooltip content={copyResult === 'success' ? '已复制' : '复制代码'}>
            <button
              type="button"
              onClick={() => void copy()}
              aria-label={copyResult === 'success' ? '代码已复制' : '复制代码'}
            >
              {copyResult === 'success' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            </button>
          </Tooltip>
        </div>
      </div>
      {showDiagram ? (
        <div
          className="markdown-mermaid-diagram"
          role="img"
          aria-label="Mermaid 图表"
          dangerouslySetInnerHTML={{ __html: rendered.svg }}
        />
      ) : (
        <pre tabIndex={0}>{children}</pre>
      )}
      {copyResult === 'error' ? (
        <span className="markdown-copy-feedback" role="status">复制失败，请选中代码手动复制。</span>
      ) : null}
    </div>
  )
}
