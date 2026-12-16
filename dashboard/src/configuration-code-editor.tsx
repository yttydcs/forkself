import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { Annotation, Compartment, EditorSelection, EditorState, Transaction } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, placeholder } from '@codemirror/view'
import type { Command } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { HighlightStyle, bracketMatching, codeFolding, foldAll, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting, unfoldAll } from '@codemirror/language'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { json, jsonLanguage, jsonParseLinter } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { lintGutter, linter, setDiagnostics } from '@codemirror/lint'
import type { Diagnostic } from '@codemirror/lint'
import { tags } from '@lezer/highlight'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Bold, Braces, Code, FoldVertical, Heading2, IndentDecrease, IndentIncrease, Link, List, Redo2, Undo2, UnfoldVertical } from 'lucide-react'
import { Button } from './ui'
import type { ContentEditorProps } from './content-editor'
import { formatConfigurationJSON } from './configuration-editor-format'

const externalChange = Annotation.define<boolean>()
const jsonDiagnostics = jsonParseLinter()
const markdownPlugins = [remarkGfm]
const foldingControls = [
  foldGutter({
    markerDOM(open) {
      const marker = document.createElement('span')
      marker.textContent = open ? '⌄' : '›'
      marker.setAttribute('aria-label', open ? '折叠此行' : '展开此行')
      return marker
    },
  }),
  codeFolding({
    placeholderDOM(_view, unfold) {
      const placeholder = document.createElement('span')
      placeholder.className = 'cm-foldPlaceholder'
      placeholder.textContent = '…'
      placeholder.setAttribute('aria-label', '展开折叠内容')
      placeholder.onclick = unfold
      return placeholder
    },
  }),
]
const tokenStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.bool, tags.null], color: 'var(--configuration-token-keyword)' },
  { tag: tags.propertyName, color: 'var(--configuration-token-property)' },
  { tag: [tags.string, tags.url], color: 'var(--configuration-token-string)' },
  { tag: tags.number, color: 'var(--configuration-token-number)' },
  { tag: tags.heading, color: 'var(--foreground)', fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.comment, color: 'var(--muted-foreground)' },
  { tag: tags.link, textDecoration: 'underline' },
])

type DiagnosticInfo = { from: number; line: number; column: number; message: string }

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent
  return /mac|iphone|ipad|ipod/i.test(platform)
}

function localizeJsonError(raw: string): string {
  if (/unterminated string/i.test(raw)) return 'JSON 格式无效：字符串缺少闭合引号'
  if (/expected double-quoted property name|expected property name/i.test(raw)) return 'JSON 格式无效：缺少带双引号的字段名'
  if (/expected ':'/i.test(raw)) return 'JSON 格式无效：字段名后缺少冒号 :'
  if (/expected ',' or '}'/i.test(raw)) return 'JSON 格式无效：对象属性间缺少逗号或 }'
  if (/expected ',' or ']'/i.test(raw)) return 'JSON 格式无效：数组元素间缺少逗号或 ]'
  if (/after JSON|unexpected non-whitespace/i.test(raw)) return 'JSON 格式无效：末尾存在多余内容'
  if (/unexpected end/i.test(raw)) return 'JSON 格式无效：内容未完整闭合'
  if (/bad control character|bad escaped character|bad unicode escape/i.test(raw)) return 'JSON 格式无效：包含无效转义或控制字符'
  return 'JSON 格式无效：请检查括号、引号或逗号'
}

function toDiagnosticInfo(doc: EditorState['doc'], issue: Diagnostic): DiagnosticInfo {
  const pos = doc.lineAt(Math.min(issue.from, doc.length))
  return {
    from: issue.from,
    line: pos.number,
    column: issue.from - pos.from + 1,
    message: localizeJsonError(issue.message),
  }
}

function configurationJSONDiagnostics(view: EditorView): Diagnostic[] {
  const source = view.state.doc.toString()
  if (!source.trim()) return []
  const diagnostics = jsonDiagnostics(view)
  let firstError: number | undefined
  if (diagnostics[0]?.from === 0) {
    // Native SyntaxError messages sometimes omit positions. The JSON grammar
    // still supplies a useful location instead of always jumping to line one.
    jsonLanguage.parser.parse(source).iterate({ enter(node) { if (node.type.isError && firstError === undefined) firstError = node.from } })
  }
  return diagnostics.map((issue, index) => ({
    ...issue,
    ...(index === 0 && firstError !== undefined ? { from: firstError, to: firstError } : {}),
    message: localizeJsonError(issue.message),
  }))
}

function safePreviewUrl(value: string) {
  const safe = defaultUrlTransform(value)
  return /^(https?:|mailto:)/i.test(safe) || safe && !/^[a-z][a-z\d+.-]*:/i.test(safe) ? safe : ''
}

const previewComponents = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  img: ({ src, alt }: { src?: string | Blob; alt?: string }) => typeof src === 'string' && safePreviewUrl(src) ? <a href={safePreviewUrl(src)} target="_blank" rel="noopener noreferrer">图片：{alt || '查看图片'}</a> : <span>图片：{alt || '不支持的图片链接'}</span>,
}

type Position = { line: number; column: number; lines: number; characters: number; canUndo: boolean; canRedo: boolean }

export default function ConfigurationCodeEditor(props: ContentEditorProps) {
  const {
    format,
    value,
    onChange,
    onSave,
    disabled = false,
    readOnly: readOnlyProp = false,
    hidePreviewToggle = false,
    id,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    resourceKey,
  } = props
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const current = useRef(props)
  const previousResource = useRef(resourceKey)
  const previousReadOnly = useRef(readOnlyProp)
  const [compartments] = useState(() => ({
    language: new Compartment(),
    writable: new Compartment(),
    attributes: new Compartment(),
    placeholder: new Compartment(),
  }))
  const [mode, setMode] = useState<'edit' | 'preview'>(() => (format === 'markdown' && readOnlyProp && !hidePreviewToggle ? 'preview' : 'edit'))
  const [issues, setIssues] = useState<DiagnosticInfo[]>([])
  const [actionError, setActionError] = useState<string | null>(null)
  const [position, setPosition] = useState<Position>({ line: 1, column: 1, lines: 1, characters: value.length, canUndo: false, canRedo: false })
  const instanceId = useId()
  const editTab = useRef<HTMLButtonElement>(null), previewTab = useRef<HTMLButtonElement>(null)
  const allowInternalPreview = format === 'markdown' && !hidePreviewToggle
  const previewing = allowInternalPreview && mode === 'preview'
  const readOnly = disabled || readOnlyProp
  const mac = isMacPlatform()

  useLayoutEffect(() => {
    current.current = {
      format,
      value,
      onChange,
      onSave,
      disabled,
      readOnly: readOnlyProp,
      id,
      'aria-label': ariaLabel,
      'aria-labelledby': ariaLabelledBy,
      'aria-describedby': ariaDescribedBy,
      resourceKey,
    }
  }, [format, value, onChange, onSave, disabled, readOnlyProp, id, ariaLabel, ariaLabelledBy, ariaDescribedBy, resourceKey])

  const reportPosition = useCallback((view: EditorView) => {
    const line = view.state.doc.lineAt(view.state.selection.main.head)
    setPosition({ line: line.number, column: view.state.selection.main.head - line.from + 1, lines: view.state.doc.lines, characters: view.state.doc.length, canUndo: undoDepth(view.state) > 0, canRedo: redoDepth(view.state) > 0 })
  }, [])

  const languageExtensions = useCallback((nextFormat: ContentEditorProps['format']): Extension => nextFormat === 'markdown' ? markdown() : nextFormat === 'json' ? [json(), lintGutter(), linter(view => {
    const next = configurationJSONDiagnostics(view)
    if (current.current.format === 'json') setIssues(next.map(issue => toDiagnosticInfo(view.state.doc, issue)))
    return next
  }, { delay: 250 })] : [], [])

  const placeholderExtension = useCallback((nextFormat: ContentEditorProps['format'], isReadOnly: boolean): Extension => (
    nextFormat === 'json' && !isReadOnly ? placeholder('{\n  \n}') : []
  ), [])

  const contentAttributes = useCallback((attrs: {
    id?: string
    ariaLabel?: string
    ariaLabelledBy?: string
    ariaDescribedBy?: string
    disabled: boolean
    readOnlyProp: boolean
  }) => EditorView.contentAttributes.of({
    role: 'textbox',
    'aria-label': attrs.ariaLabel ?? '正文内容',
    'aria-multiline': 'true',
    'aria-readonly': String(attrs.disabled || attrs.readOnlyProp),
    spellcheck: 'false',
    ...(attrs.readOnlyProp && !attrs.disabled ? { tabindex: '0' } : {}),
    ...(attrs.id ? { id: attrs.id } : {}),
    ...(attrs.ariaLabelledBy ? { 'aria-labelledby': attrs.ariaLabelledBy } : {}),
    ...(attrs.ariaDescribedBy ? { 'aria-describedby': attrs.ariaDescribedBy } : {}),
  }), [])

  const createState = useCallback((initial: ContentEditorProps) => {
    const initialReadOnly = initial.disabled === true || initial.readOnly === true
    return EditorState.create({
      doc: initial.value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        foldingControls,
        highlightActiveLine(),
        EditorView.lineWrapping,
        indentUnit.of('  '),
        syntaxHighlighting(tokenStyle),
        keymap.of([{ key: 'Mod-s', run: () => { if (!current.current.disabled && !current.current.readOnly) current.current.onSave?.(); return true } }, ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap]),
        compartments.language.of(languageExtensions(initial.format)),
        compartments.placeholder.of(placeholderExtension(initial.format, initialReadOnly)),
        compartments.writable.of([EditorState.readOnly.of(initialReadOnly), EditorView.editable.of(!initialReadOnly)]),
        compartments.attributes.of(contentAttributes({
          id: initial.id,
          ariaLabel: initial['aria-label'],
          ariaLabelledBy: initial['aria-labelledby'],
          ariaDescribedBy: initial['aria-describedby'],
          disabled: initial.disabled === true,
          readOnlyProp: initial.readOnly === true,
        })),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            setActionError(null)
            if (!update.transactions.some(transaction => transaction.annotation(externalChange))) current.current.onChange(update.state.doc.toString())
          }
          if (update.docChanged || update.selectionSet || update.transactions.some(transaction => transaction.effects.length > 0)) reportPosition(update.view)
        }),
      ],
    })
  }, [compartments, contentAttributes, languageExtensions, placeholderExtension, reportPosition])

  useLayoutEffect(() => {
    if (!host.current) return
    const view = new EditorView({ parent: host.current, state: createState(current.current) })
    editor.current = view
    reportPosition(view)
    return () => { editor.current = null; view.destroy() }
  }, [createState, reportPosition])

  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    if (previousResource.current !== resourceKey) {
      previousResource.current = resourceKey
      previousReadOnly.current = readOnlyProp
      view.setState(createState(current.current))
      setMode(format === 'markdown' && readOnlyProp ? 'preview' : 'edit')
      setIssues([])
      setActionError(null)
      reportPosition(view)
    } else if (view.state.doc.toString() !== value) {
      const ranges = view.state.selection.ranges.map(range => EditorSelection.range(Math.min(range.anchor, value.length), Math.min(range.head, value.length)))
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, selection: EditorSelection.create(ranges, view.state.selection.mainIndex), annotations: [externalChange.of(true), Transaction.addToHistory.of(false)] })
    }
  }, [value, resourceKey, format, readOnlyProp, createState, reportPosition])

  useLayoutEffect(() => {
    if (previousReadOnly.current === readOnlyProp) return
    previousReadOnly.current = readOnlyProp
    if (readOnlyProp && format === 'markdown') setMode('preview')
  }, [readOnlyProp, format])

  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    setIssues([])
    setActionError(null)
    view.dispatch({
      effects: [
        compartments.language.reconfigure(languageExtensions(format)),
        compartments.placeholder.reconfigure(placeholderExtension(format, readOnly)),
      ],
    })
  }, [compartments, languageExtensions, placeholderExtension, format, readOnly])

  useLayoutEffect(() => {
    editor.current?.dispatch({
      effects: [
        compartments.writable.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
        compartments.attributes.reconfigure(contentAttributes({ id, ariaLabel, ariaLabelledBy, ariaDescribedBy, disabled, readOnlyProp })),
      ],
    })
  }, [compartments, contentAttributes, readOnly, disabled, readOnlyProp, id, ariaLabel, ariaLabelledBy, ariaDescribedBy])

  useLayoutEffect(() => { if (!previewing) editor.current?.requestMeasure() }, [previewing])

  function command(run: Command, changesContent = true) { const view = editor.current; if (!view || disabled || changesContent && readOnly) return; setActionError(null); run(view); view.focus() }
  function replaceSelection(before: string, after: string, placeholderText: string) {
    const view = editor.current
    if (!view || readOnly) return
    const { from, to } = view.state.selection.main, body = view.state.sliceDoc(from, to) || placeholderText
    view.dispatch({ changes: { from, to, insert: `${before}${body}${after}` }, selection: { anchor: from + before.length, head: from + before.length + body.length }, annotations: [Transaction.userEvent.of('input.format'), isolateHistory.of('full')] })
    view.focus()
  }
  function prefixLines(prefix: string) {
    const view = editor.current
    if (!view || readOnly) return
    const range = view.state.selection.main, first = view.state.doc.lineAt(range.from), last = view.state.doc.lineAt(range.empty ? range.to : Math.max(range.from, range.to - 1))
    const body = view.state.sliceDoc(first.from, last.to).split('\n').map(line => prefix + line).join('\n')
    view.dispatch({ changes: { from: first.from, to: last.to, insert: body }, annotations: [Transaction.userEvent.of('input.format'), isolateHistory.of('full')] }); view.focus()
  }
  function formatJSON() {
    const view = editor.current
    if (!view || readOnly) return
    try {
      const nextValue = formatConfigurationJSON(view.state.doc.toString())
      if (nextValue !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: nextValue }, annotations: [Transaction.userEvent.of('input.format'), isolateHistory.of('full')] })
      setIssues([]); setActionError(null); view.focus()
    } catch (error) {
      if (error instanceof RangeError) { setActionError(error.message); return }
      if (!(error instanceof SyntaxError)) throw error
      const next = configurationJSONDiagnostics(view)
      setIssues(next.map(issue => toDiagnosticInfo(view.state.doc, issue)))
      view.dispatch(setDiagnostics(view.state, next))
      setActionError('JSON 格式无效，未更改内容。')
    }
  }
  function locateError() {
    const view = editor.current, issue = issues[0]
    if (!view || !issue || disabled) return
    view.dispatch({ selection: { anchor: issue.from }, scrollIntoView: true }); view.focus()
  }
  function tabKey(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'edit' : event.key === 'End' ? 'preview' : mode === 'edit' ? 'preview' : 'edit'
    setMode(next); (next === 'edit' ? editTab : previewTab).current?.focus()
  }
  const firstIssue = issues[0]
  const showTools = !readOnlyProp || format === 'json'
  const showToolbar = showTools || allowInternalPreview
  const shortcutPrefix = mac ? '⌘' : 'Ctrl+'
  return <div className={`configuration-code-editor${readOnly ? ' is-readonly' : ''}`}>
    {showToolbar ? <div className="configuration-editor-toolbar" role="toolbar" aria-label="内容编辑工具">
      {showTools ? <div className="configuration-editor-tools">
        {!readOnlyProp ? <>
          <Button size="sm" variant="quiet" aria-label="撤销" title={`撤销 · ${mac ? '⌘Z' : 'Ctrl+Z'}`} disabled={readOnly || !position.canUndo || previewing} onMouseDown={event => event.preventDefault()} onClick={() => command(undo)}><Undo2 size={15} /></Button>
          <Button size="sm" variant="quiet" aria-label="重做" title={`重做 · ${mac ? '⌘⇧Z' : 'Ctrl+Shift+Z'}`} disabled={readOnly || !position.canRedo || previewing} onMouseDown={event => event.preventDefault()} onClick={() => command(redo)}><Redo2 size={15} /></Button>
        </> : null}
        {format === 'markdown' && !readOnlyProp ? <>
          <Button size="sm" variant="quiet" aria-label="加粗" title="加粗" disabled={readOnly || previewing} onMouseDown={event => event.preventDefault()} onClick={() => replaceSelection('**', '**', '加粗文字')}><Bold size={15} /></Button>
          <Button size="sm" variant="quiet" aria-label="标题" title="标题" disabled={readOnly || previewing} onMouseDown={event => event.preventDefault()} onClick={() => prefixLines('## ')}><Heading2 size={16} /></Button>
          <Button size="sm" variant="quiet" aria-label="列表" title="列表" disabled={readOnly || previewing} onMouseDown={event => event.preventDefault()} onClick={() => prefixLines('- ')}><List size={16} /></Button>
          <Button size="sm" variant="quiet" aria-label="插入链接" title="插入链接" disabled={readOnly || previewing} onMouseDown={event => event.preventDefault()} onClick={() => replaceSelection('[', '](https://example.com)', '链接文字')}><Link size={15} /></Button>
          <Button size="sm" variant="quiet" aria-label="代码块" title="代码块" disabled={readOnly || previewing} onMouseDown={event => event.preventDefault()} onClick={() => replaceSelection('```\n', '\n```', '代码')}><Code size={16} /></Button>
        </> : format === 'json' ? <>
          {!readOnlyProp ? <Button size="sm" variant="quiet" aria-label="格式化 JSON" disabled={readOnly} onClick={formatJSON}><Braces size={15} /><span>格式化</span></Button> : null}
          <Button size="sm" variant="quiet" aria-label="折叠全部" title="折叠全部" disabled={disabled} onClick={() => command(foldAll, false)}><FoldVertical size={15} /></Button>
          <Button size="sm" variant="quiet" aria-label="展开全部" title="展开全部" disabled={disabled} onClick={() => command(unfoldAll, false)}><UnfoldVertical size={15} /></Button>
        </> : null}
        {!readOnlyProp ? <>
          <Button size="sm" variant="quiet" aria-label="减少缩进" title={`减少缩进 · ${shortcutPrefix}[`} disabled={readOnly || previewing} onMouseDown={event => event.preventDefault()} onClick={() => command(indentLess)}><IndentDecrease size={16} /></Button>
          <Button size="sm" variant="quiet" aria-label="增加缩进" title={`增加缩进 · ${shortcutPrefix}]`} disabled={readOnly || previewing} onMouseDown={event => event.preventDefault()} onClick={() => command(indentMore)}><IndentIncrease size={16} /></Button>
        </> : null}
      </div> : null}
      {allowInternalPreview ? <div className="configuration-editor-mode" role="tablist" aria-label="Markdown视图" onKeyDown={tabKey}>
        <button ref={editTab} id={`${instanceId}-edit-tab`} type="button" role="tab" aria-selected={!previewing} aria-controls={`${instanceId}-edit`} tabIndex={!previewing ? 0 : -1} disabled={disabled} onClick={() => setMode('edit')}>编辑</button>
        <button ref={previewTab} id={`${instanceId}-preview-tab`} type="button" role="tab" aria-selected={previewing} aria-controls={`${instanceId}-preview`} tabIndex={previewing ? 0 : -1} disabled={disabled} onClick={() => setMode('preview')}>预览</button>
      </div> : null}
    </div> : null}
    <section id={`${instanceId}-edit`} role={allowInternalPreview ? 'tabpanel' : undefined} aria-labelledby={allowInternalPreview ? `${instanceId}-edit-tab` : undefined} hidden={previewing}><div className="configuration-code-editor-host" ref={host} /></section>
    {allowInternalPreview ? <section id={`${instanceId}-preview`} className="configuration-markdown-preview" role="tabpanel" aria-label="Markdown预览" hidden={!previewing}>{previewing ? <Markdown remarkPlugins={markdownPlugins} skipHtml urlTransform={safePreviewUrl} components={previewComponents}>{value}</Markdown> : null}</section> : null}
    {actionError ? <p className="configuration-editor-error" role="alert">{actionError}</p> : null}
    {format === 'json' ? <div className={`configuration-json-diagnostics${firstIssue ? ' has-error' : ''}`} role="status" aria-label="JSON检查" aria-live="polite">{firstIssue ? <><span>第{firstIssue.line}行，第{firstIssue.column}列：{firstIssue.message}</span><Button size="sm" variant="quiet" aria-label="定位JSON错误" disabled={disabled} onClick={locateError}>定位</Button></> : <span>JSON 语法检查</span>}</div> : null}
    <div className="configuration-editor-status"><span>第 {position.line} 行，第 {position.column} 列 · {position.lines} 行 · {position.characters} 字符{readOnly ? ' · 只读' : ''}</span><span>{readOnly ? 'Tab 切换焦点 · 可选择并复制正文' : `Tab 切换焦点 · ${shortcutPrefix}[ / ] 缩进${onSave ? ` · ${shortcutPrefix}S 保存` : ''}`}</span></div>
  </div>
}
