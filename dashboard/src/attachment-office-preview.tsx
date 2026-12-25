import { useEffect, useMemo, useRef, useState } from 'react'
import { maxOfficeBytes, readPreviewBytes, type OfficeKind } from './attachment-preview'
import { documentMarks, placeDocumentPoint, useDocumentReview } from './document-review'
import OfficeDocument from './office-document'
import { openOfficePackage, type OfficePackage } from './office-package'
import { readWorkbook, type Worksheet } from './office-workbook'
import './office-sheet.css'

function problem(err: unknown) {
  return err instanceof Error && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '无法读取此文档，请检查文件格式。'
}

function column(index: number): string {
  return (index >= 26 ? column(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26)
}

function Sheet({ name, sheet }: { name: string; sheet: Worksheet }) {
  const { rows, widths, truncated } = sheet
  const review = useDocumentReview()
  const [selection, select] = useState([0, 0])
  const focus = review?.focus
  useEffect(() => {
    const anchor = focus?.region.document
    if (anchor?.kind !== 'xlsx' || anchor.sheet !== name) return
    const match = /^([A-Z]+)(\d+)$/.exec(anchor.cell)
    if (!match) return
    const r = Number(match[2]) - 1
    const c = widths.findIndex((_, i) => column(i) === match[1])
    if (rows[r]?.[c] && !rows[r][c].hidden) select([r, c])
  }, [focus, name, rows, widths])
  const [row, col] = selection
  const selected = rows[row]?.[col]
  const display = selected?.formula ?? selected?.text ?? ''
  if (!rows.length) return <div className="attachment-preview-state">{truncated ? '内容超出预览范围。' : '此工作表为空。'}</div>
  return <>
    <div className="office-formula">
      <span>{column(col)}{row + 1}</span><i aria-hidden>fx</i>
      <span title={display}>{display}</span>
    </div>
    <div className="office-sheet" tabIndex={0}>
      <table aria-label={name} style={{ width: 46 + widths.reduce((a, b) => a + b, 0) }}>
        <colgroup><col style={{ width: 46 }} />
          {widths.map((width, i) => <col key={i} style={{ width }} />)}
        </colgroup>
        <thead><tr><th />{widths.map((_, i) =>
          <th key={i} scope="col" className={i === col ? 'is-active' : ''}>{column(i)}</th>)}</tr></thead>
        <tbody>{rows.map((cells, r) => <tr key={r}>
          <th scope="row" className={r === row ? 'is-active' : ''}>{r + 1}</th>
          {cells.map((cell, c) => {
            if (cell.hidden) return null
            const address = column(c) + (r + 1)
            const anchor = { kind: 'xlsx', sheet: name, cell: address } as const
            return <td key={c} data-cell={address} colSpan={cell.colSpan} rowSpan={cell.rowSpan}
              style={{ fontWeight: cell.bold ? 600 : undefined, color: cell.color, background: cell.background, textAlign: cell.align }}
              className={r === row && c === col ? 'is-active' : ''}
              onClick={e => {
                select([r, c])
                if (review?.placing) {
                  const value = cell.formula && cell.formula !== cell.text ? cell.text + ' · ' + cell.formula : cell.text
                  placeDocumentPoint(review, e, anchor, value)
                }
              }}>
              <span className="office-cell-value" title={cell.formula ?? cell.text}>{cell.text}</span>
              {documentMarks(review, anchor)}
            </td>
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {truncated && <div className="attachment-preview-notice" role="status">仅预览前 200 行、64 列以内的部分内容。</div>}
  </>
}

function Workbook({ pkg }: { pkg: OfficePackage }) {
  const focus = useDocumentReview()?.focus
  const [index, change] = useState(0)
  const tabs = useRef<HTMLDivElement>(null)
  useEffect(() => {
    tabs.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [index])
  const book = useMemo(() => {
    try { return readWorkbook(pkg) }
    catch (err) { return { error: problem(err) } }
  }, [pkg])
  const sheets = 'sheets' in book ? book.sheets : undefined
  useEffect(() => {
    const anchor = focus?.region.document
    if (anchor?.kind !== 'xlsx' || !sheets) return
    const next = sheets.findIndex(sheet => sheet.name === anchor.sheet)
    if (next >= 0) change(next)
  }, [focus, sheets])
  const active = sheets?.[index]
  const result = useMemo(() => {
    try { return active && active.read() }
    catch (err) { return problem(err) }
  }, [active])
  if ('error' in book) return <div role="alert" className="attachment-preview-state is-error">{book.error}</div>
  return <div className="office-workbook">
    {typeof result === 'string'
      ? <div role="alert" className="attachment-preview-state is-error">{result}</div>
      : active && result && <Sheet key={index} name={active.name} sheet={result} />}
    <div className="office-tabs" role="group" aria-label="工作表" ref={tabs}>
      {book.sheets.map(({ name }, i) =>
        <button type="button" key={i} aria-pressed={index === i} onClick={() => change(i)}>{name}</button>)}
    </div>
  </div>
}

export default function AttachmentOfficePreview({ url, mime, kind }: { url: string; mime: string; kind: OfficeKind }) {
  const [result, setResult] = useState<OfficePackage | string>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    readPreviewBytes(url, signal, maxOfficeBytes, mime).then(bytes => {
      if (!signal.aborted) setResult(openOfficePackage(bytes, kind))
    }).catch(err => { if (!signal.aborted) setResult(problem(err)) })
    return () => controller.abort()
  }, [url, mime, kind])
  if (!result) return <div role="status" className="attachment-preview-state">正在加载文档…</div>
  if (typeof result === 'string') return <div role="alert" className="attachment-preview-state is-error">{result}</div>
  return kind === 'xlsx' ? <Workbook pkg={result} /> : <OfficeDocument pkg={result} kind={kind} />
}
