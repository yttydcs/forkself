import { Component, lazy, Suspense, useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { UIButton as Button } from '@/components/ui'
import './configuration-content-editor.css'

export type ContentEditorProps = {
  format: 'markdown' | 'json' | 'text'
  value: string
  onChange: (value: string) => void
  onSave?: () => void
  disabled?: boolean
  /** Allows selection and preview while blocking edits and save shortcuts. */
  readOnly?: boolean
  /** Hides the built-in Markdown edit/preview tabs when the parent provides a unified preview mode. */
  hidePreviewToggle?: boolean
  id?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  className?: string
  resourceKey?: string
}

class EditorBoundary extends Component<{ children: ReactNode; retry: () => void }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: unknown) { return { error: error instanceof Error ? error : new Error('无法加载正文编辑器。') } }
  render() {
    return this.state.error ? <div className="configuration-editor-load-error" role="alert"><strong>正文编辑器加载失败，当前草稿仍保留。</strong><span>{this.state.error.message}</span><Button variant="outline" size="sm" onClick={this.props.retry}>重新加载编辑器</Button></div> : this.props.children
  }
}

export function ContentEditor({ className = '', disabled = false, readOnly = false, onChange, onSave, ...props }: ContentEditorProps) {
  const [attempt, setAttempt] = useState(0)
  const isDisabled = Boolean(disabled)
  const isReadOnly = Boolean(readOnly)
  const handleChange = useCallback((nextValue: string) => {
    if (isDisabled || isReadOnly) return
    onChange(nextValue)
  }, [isDisabled, isReadOnly, onChange])
  const handleSave = useCallback(() => {
    if (isDisabled || isReadOnly) return
    onSave?.()
  }, [isDisabled, isReadOnly, onSave])
  // A new lazy identity permits an explicit retry after a failed chunk load.
  const Editor = useMemo(() => lazy(() => import('./configuration-code-editor')), [attempt])
  return <div
    className={`configuration-content-editor${className ? ` ${className}` : ''}`}
    data-editor-format={props.format}
    data-readonly={isReadOnly ? 'true' : undefined}
    data-disabled={isDisabled ? 'true' : undefined}
  >
    <EditorBoundary key={attempt} retry={() => setAttempt(value => value + 1)}>
      <Suspense fallback={<div className="configuration-editor-loading" role="status">正在加载正文编辑器…</div>}>
        <Editor {...props} disabled={isDisabled} readOnly={isReadOnly} onChange={handleChange} onSave={onSave ? handleSave : undefined} />
      </Suspense>
    </EditorBoundary>
  </div>
}
