import { describe, expect, it, vi } from 'vitest'
import type { OfficePackage } from './office-package'
import { readWorkbook } from './office-workbook'

const first = 'xl/worksheets/sheet1.xml'
const second = 'xl/worksheets/sheet2.xml'

function workbook(sheet: string, parts: Record<string, string> = {}, date1904 = false) {
  const files: Record<string, string> = {
    'xl/workbook.xml': `<workbook xmlns:r="urn:relationships">
      <workbookPr date1904="${date1904}"/>
      <sheets>
        <sheet name="隐藏" state="hidden" r:id="no"/>
        <sheet name="月度统计" r:id="a"/>
        <sheet name="秘密" state="veryHidden" r:id="no"/>
        <sheet name="明细" r:id="b"/>
      </sheets>
    </workbook>`,
    [first]: '<worksheet>' + sheet + '</worksheet>',
    [second]: '<worksheet><sheetData/></worksheet>',
    ...parts,
  }
  const xml = vi.fn((path: string) => {
    if (!files[path]) throw new Error('文件缺失')
    return new DOMParser().parseFromString(files[path], 'application/xml')
  })
  const pkg: OfficePackage = {
    xml, has: (path: string) => path in files,
    image: () => undefined,
    relationships: () => new Map([['b', second], ['a', first], ['no', 'xl/worksheets/hidden.xml']]),
  }
  return { xml, ...readWorkbook(pkg) }
}

describe('spreadsheet preview', () => {
  it('loads only visible sheets on demand and preserves styled merged headers and sparse coordinates', () => {
    const { xml, sheets } = workbook(`
      <cols><col min="1" max="2" width="20"/></cols>
      <sheetData>
        <row r="1"><c r="A1" t="s" s="1"><v>0</v></c></row>
        <row r="4"><c r="C4" t="inlineStr"><is><t>&lt;img src="https://invalid"&gt;</t></is></c></row>
      </sheetData>
      <mergeCells><mergeCell ref="A1:C2"/></mergeCells>`, {
      'xl/sharedStrings.xml': '<sst><si><r><t>月度</t></r><rPh><t>ignore</t></rPh><r><t>统计</t></r></si></sst>',
      'xl/styles.xml': `<styleSheet>
        <fonts><font/><font><b/><color rgb="FFFFFFFF"/></font></fonts>
        <fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="00173463"/></patternFill></fill></fills>
        <cellXfs><xf/><xf fontId="1" fillId="1"><alignment horizontal="center"/></xf></cellXfs>
      </styleSheet>`,
    })
    expect(sheets.map(s => s.name)).toEqual(['月度统计', '明细'])
    expect(xml).toHaveBeenCalledTimes(1)
    const { rows, widths, truncated } = sheets[0].read()
    expect(xml).not.toHaveBeenCalledWith(second)
    expect(truncated).toBe(false)
    expect(rows[0][0]).toMatchObject({ text: '月度统计', colSpan: 3, rowSpan: 2, bold: true, color: '#FFFFFF', background: '#173463', align: 'center' })
    expect(rows[1][2].hidden).toBe(true)
    expect(rows[2][0].text).toBe('')
    expect(rows[3][2].text).toBe('<img src="https://invalid">')
    expect(widths[0]).toBeGreaterThan(widths[2])
    expect(sheets[1].read().rows).toEqual([])
  })

  it('shows cached values, never evaluates formulas, and leaves an uncached formula visible', () => {
    const { sheets } = workbook(`<sheetData><row>
      <c s="1"><f>SUM(B1:C1)</f><v>1234.5</v></c>
      <c s="2"><v>0.125</v></c>
      <c t="b"><v>1</v></c>
      <c t="e"><v>#N/A</v></c>
      <c><f>WEBSERVICE("https://invalid")</f><v/></c>
    </row></sheetData>`, {
      'xl/styles.xml': '<styleSheet><cellXfs><xf/><xf numFmtId="4"/><xf numFmtId="10"/></cellXfs></styleSheet>',
    })
    const row = sheets[0].read().rows[0]
    expect(row[0]).toMatchObject({ formula: '=SUM(B1:C1)', text: '1,234.50' })
    expect(row.map(c => c.text)).toEqual(['1,234.50', '12.50%', 'TRUE', '#N/A', '=WEBSERVICE("https://invalid")'])
  })

  it('formats both date systems without timezone shifts, including serial 60 and month-only formats', () => {
    const dates = '<sheetData><row><c><v>60</v></c><c><v>61</v></c><c s="1"><v>61.5</v></c><c s="2"><v>61</v></c></row></sheetData>'
    const styles = { 'xl/styles.xml': `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy-mm"/></numFmts>
      <cellXfs><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="164"/></cellXfs></styleSheet>` }
    expect(workbook(dates, styles).sheets[0].read().rows[0].map(c => c.text))
      .toEqual(['1900-02-29', '1900-03-01', '1900-03-01 12:00', '1900-03'])
    expect(workbook(dates, styles, true).sheets[0].read().rows[0][0].text).toBe('1904-03-01')
  })

  it('bounds sparse ranges and does not render data from hidden rows and columns', () => {
    const { sheets } = workbook(`<dimension ref="A1:XFD1048576"/>
      <cols><col min="2" max="2" hidden="1"/></cols>
      <sheetData><row hidden="1"><c><v>secret</v></c></row>
        <row><c r="B2"><v>secret</v></c><c r="C2"><v>42</v></c><c r="XFD2"><v>1</v></c></row>
        <row r="1048576"><c><v>1</v></c></row>
      </sheetData>`)
    const result = sheets[0].read()
    expect(result.truncated).toBe(true)
    expect(result.rows.map(row => row.map(c => c.text))).toEqual([['', '', ''], ['', '', '42']])
  })

  it('rejects invalid shared string references and invalid workbooks', () => {
    expect(() => workbook('<sheetData><row><c t="s"><v>999</v></c></row></sheetData>').sheets[0].read()).toThrow('共享文本')
    expect(() => workbook('', { 'xl/workbook.xml': '<workbook/>' })).toThrow('工作表')
  })
})
