import type { OfficePackage } from './office-package'

export type Cell = {
  text: string
  formula?: string
  bold?: boolean
  color?: string
  background?: string
  align?: 'left' | 'center' | 'right'
  colSpan?: number
  rowSpan?: number
  hidden?: boolean
}
export type Worksheet = { rows: Cell[][]; widths: number[]; truncated: boolean }
type Style = { look: Partial<Cell>; format?: (value: number) => string }

const maxRows = 200
const maxCols = 64
const workbookPath = 'xl/workbook.xml'

function* elements(parent: Element | undefined, name: string) {
  for (let el = parent?.firstElementChild; el; el = el.nextElementSibling) {
    if (el.localName === name) yield el
  }
}

function child(parent: Element | undefined, name: string) {
  for (const el of elements(parent, name)) return el
}

function enabled(value: string | null | undefined) {
  return value === 'true' || value === '1'
}

function richText(item: Element | undefined) {
  const plain = child(item, 't')
  if (plain) return plain.textContent ?? ''
  return Array.from(elements(item, 'r'), run => child(run, 't')?.textContent ?? '').join('')
}

function rgb(el?: Element) {
  const hex = /^(?:[\da-f]{2})?([\da-f]{6})$/i.exec(el?.getAttribute('rgb') ?? '')
  if (hex) return '#' + hex[1]
  if (el?.getAttribute('theme') === '0') return '#ffffff'
  if (el?.getAttribute('theme') === '1') return '#000000'
}

const standardFormats: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%',
  14: 'yyyy-mm-dd', 15: 'yyyy-mm-dd', 16: 'mm-dd', 17: 'yyyy-mm',
  18: 'hh:mm', 19: 'hh:mm:ss', 20: 'hh:mm', 21: 'hh:mm:ss', 22: 'yyyy-mm-dd hh:mm',
  37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00',
}

function numberFormat(input: string, date1904: boolean): Style['format'] {
  const fmt = input.split(';', 1)[0].replace(/"[^"]*"|\[[^\]]*\]|\\.|_.|\*./g, '').toLowerCase()
  const date = /[yd]/.test(fmt) || /^m+$/.test(fmt)
  const time = /[hs]/.test(fmt)
  if (date || time) {
    return n => {
      if (n < 0 || n >= 2958466) return String(n)
      // Excel counts 1900-02-29. Keep that label instead of shifting real dates.
      const days = Math.floor(n)
      const offset = date1904 ? 24107 : days < 60 ? 25568 : 25569
      const iso = new Date((days - offset) * 86400000 + Math.round((n - days) * 86400) * 1000).toISOString()
      const ymd = !date1904 && days === 60 ? '1900-02-29' : iso.slice(0, 10)
      const day = fmt.includes('y') ? (fmt.includes('d') ? ymd : ymd.slice(0, 7)) : fmt.includes('d') ? ymd.slice(5) : ymd.slice(5, 7)
      const clock = iso.slice(11, fmt.includes('s') ? 19 : 16)
      return date ? (time ? day + ' ' + clock : day) : clock
    }
  }
  const pattern = /^([#$¥€£￥,0]+)(?:\.([0#]+))?(%)?$/.exec(fmt)
  if (!pattern) return
  const decimal = pattern[2] ?? ''
  const formatter = new Intl.NumberFormat('en-US', {
    style: pattern[3] ? 'percent' : 'decimal',
    useGrouping: pattern[1].includes(','),
    minimumIntegerDigits: Math.max(1, Math.min(21, pattern[1].replace(/[^0]/g, '').length)),
    minimumFractionDigits: Math.min(15, decimal.replace(/#/g, '').length),
    maximumFractionDigits: Math.min(15, decimal.length),
  })
  const currency = pattern[1].match(/[$¥€£￥]/)?.[0] ?? ''
  return n => currency + formatter.format(n)
}

function readStyles(pkg: OfficePackage, date1904: boolean): Style[] {
  if (!pkg.has('xl/styles.xml')) return []
  const root = pkg.xml('xl/styles.xml').documentElement
  const formats = new Map<number, Style['format']>()
  const custom = new Map<number, string>()
  for (const format of elements(child(root, 'numFmts'), 'numFmt')) {
    custom.set(Number(format.getAttribute('numFmtId')), format.getAttribute('formatCode') ?? '')
  }
  const fonts = Array.from(elements(child(root, 'fonts'), 'font'), font => {
    const bold = child(font, 'b')
    return { color: rgb(child(font, 'color')), bold: !!bold && !['0', 'false'].includes(bold.getAttribute('val') ?? '') }
  })
  const fills = Array.from(elements(child(root, 'fills'), 'fill'), fill => {
    const pattern = child(fill, 'patternFill')
    return pattern?.getAttribute('patternType') === 'solid' ? rgb(child(pattern, 'fgColor')) : undefined
  })
  const styles: Style[] = []
  for (const xf of elements(child(root, 'cellXfs'), 'xf')) {
    if (styles.length >= 8192) break
    const id = Number(xf.getAttribute('numFmtId'))
    if (!formats.has(id)) formats.set(id, numberFormat(custom.get(id) ?? standardFormats[id] ?? '', date1904))
    const look: Partial<Cell> = { ...fonts[Number(xf.getAttribute('fontId'))], background: fills[Number(xf.getAttribute('fillId'))] }
    const align = child(xf, 'alignment')?.getAttribute('horizontal')
    if (align === 'left' || align === 'center' || align === 'right') look.align = align
    styles.push({ look, format: formats.get(id) })
  }
  return styles
}

function readCell(el: Element, strings: string[], styles: Style[]): Cell {
  const style = styles[Number(el.getAttribute('s'))]
  const cached = child(el, 'v')?.textContent ?? ''
  const f = child(el, 'f')
  const cell: Cell = { text: cached, ...style?.look }
  if (f?.textContent) cell.formula = '=' + f.textContent.replace(/^=/, '')
  const type = el.getAttribute('t') ?? 'n'
  if (f && cached === '') cell.text = cell.formula ?? '公式结果未缓存'
  else if (type === 'inlineStr') cell.text = richText(child(el, 'is'))
  else if (type === 's') {
    if (!/^\d+$/.test(cached) || strings[Number(cached)] === undefined) throw new Error('表格的共享文本引用无效。')
    cell.text = strings[Number(cached)]
  } else if (type === 'b') cell.text = enabled(cached) ? 'TRUE' : 'FALSE'
  else if (type === 'n' && cached && Number.isFinite(Number(cached))) {
    cell.align ??= 'right'
    if (style?.format) cell.text = style.format(Number(cached))
  }
  return cell
}

function position(ref: string) {
  const parts = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)
  if (!parts) throw new Error('表格的单元格位置无效。')
  let col = 0
  for (const letter of parts[1]) col = col * 26 + letter.charCodeAt(0) - 64
  return { col: col - 1, row: Number(parts[2]) - 1 }
}

function readSheet(sheet: XMLDocument, strings: string[], styles: Style[]): Worksheet {
  const root = sheet.documentElement
  const data = child(root, 'sheetData')
  if (root.localName !== 'worksheet' || !data) throw new Error('工作表数据无效。')
  const widths = Array<number>(maxCols).fill(104)
  const hidden = new Set<number>()
  for (const col of elements(child(root, 'cols'), 'col')) {
    const width = Number(col.getAttribute('width'))
    const end = Math.min(maxCols, Number(col.getAttribute('max')))
    for (let i = Math.max(0, Number(col.getAttribute('min')) - 1); i < end; i++) {
      if (enabled(col.getAttribute('hidden'))) hidden.add(i)
      if (width > 0) widths[i] = Math.max(42, Math.min(360, Math.round(width * 7 + 5)))
    }
  }

  // Never allocate from dimension, span or shared-string counts supplied by the file.
  const rows: Cell[][] = []
  let cols = 0, rowIndex = -1, charsLeft = 1 << 20, truncated = false
  for (const row of elements(data, 'row')) {
    rowIndex = row.hasAttribute('r') ? Number(row.getAttribute('r')) - 1 : rowIndex + 1
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) throw new Error('工作表行号无效。')
    if (rowIndex >= maxRows) { truncated = true; break }
    if (enabled(row.getAttribute('hidden'))) continue
    let col = -1
    for (const el of elements(row, 'c')) {
      const ref = el.getAttribute('r')
      col = ref ? position(ref).col : col + 1
      if (col >= maxCols || charsLeft <= 0) { truncated = true; break }
      if (hidden.has(col)) continue
      const cell = readCell(el, strings, styles)
      const cost = cell.text.length + (cell.formula?.length ?? 0)
      if (cost > charsLeft) { truncated = true; charsLeft = 0; break }
      charsLeft -= cost
      const cells = rows[rowIndex] ??= []
      cells[col] = cell
      cols = Math.max(cols, col + 1)
    }
  }

  let mergeBudget = maxRows * maxCols
  for (const area of elements(child(root, 'mergeCells'), 'mergeCell')) {
    const [first, last] = (area.getAttribute('ref') ?? '').split(':')
    const start = position(first), end = position(last ?? first)
    if (end.row >= maxRows || end.col >= maxCols) truncated = true
    if (start.row >= maxRows || start.col >= maxCols) continue
    const rowSpan = Math.min(end.row + 1, maxRows) - start.row
    const colSpan = Math.min(end.col + 1, maxCols) - start.col
    mergeBudget -= rowSpan * colSpan
    if (rowSpan < 1 || colSpan < 1 || mergeBudget < 0) throw new Error('工作表的合并范围无效。')
    cols = Math.max(cols, start.col + colSpan)
    for (let r = start.row; r < start.row + rowSpan; r++) {
      const cells = rows[r] ??= []
      for (let c = start.col; c < start.col + colSpan; c++) {
        cells[c] = r === start.row && c === start.col
          ? { ...(cells[c] ?? { text: '' }), rowSpan, colSpan }
          : { text: '', hidden: true }
      }
    }
  }
  return {
    rows: Array.from({ length: rows.length }, (_, r) => Array.from({ length: cols }, (_, c) => rows[r]?.[c] ?? { text: '' })),
    widths: widths.slice(0, cols), truncated,
  }
}

export function readWorkbook(pkg: OfficePackage) {
  const book = pkg.xml(workbookPath).documentElement
  const links = pkg.relationships(workbookPath)
  const date1904 = enabled(child(book, 'workbookPr')?.getAttribute('date1904'))
  const sheets: { name: string; read: () => Worksheet }[] = []
  let styles: Style[] | undefined, strings: string[] | undefined
  for (const sheet of elements(child(book, 'sheets'), 'sheet')) {
    if (['hidden', 'veryHidden'].includes(sheet.getAttribute('state') ?? '')) continue
    const id = Array.from(sheet.attributes).find(a => a.localName === 'id')?.value
    const path = id && links.get(id)
    if (!path || !/^xl\/worksheets\/[^/]+\.xml$/.test(path)) continue
    if (sheets.length >= 200) throw new Error('工作表数量超出预览限制，请下载后查看。')
    sheets.push({
      name: sheet.getAttribute('name') || '工作表 ' + (sheets.length + 1),
      read() {
        styles ??= readStyles(pkg, date1904)
        strings ??= pkg.has('xl/sharedStrings.xml')
          ? Array.from(elements(pkg.xml('xl/sharedStrings.xml').documentElement, 'si'), richText) : []
        return readSheet(pkg.xml(path), strings, styles)
      },
    })
  }
  if (book.localName !== 'workbook' || !sheets.length) throw new Error('未找到可预览的工作表。')
  return { sheets }
}
