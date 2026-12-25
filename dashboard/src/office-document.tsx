import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ReviewBlock, ReviewPage, useDocumentReview } from './document-review'
import type { OfficePackage } from './office-package'
import './office-document.css'

type Props = { pkg: OfficePackage; kind: 'docx' | 'pptx' }

function child(node: Element | undefined, name: string) {
  return node && Array.from(node.children).find(item => item.localName === name)
}

function attr(node: Element | undefined, name: string, qualified = false) {
  return node && Array.from(node.attributes).find(a => a.localName === name && (!qualified || a.prefix))?.value
}

function root(pkg: OfficePackage, path: string, name: string) {
  const element = pkg.xml(path).documentElement
  if (element.localName !== name) throw new Error('文档结构不正确')
  if (element.getElementsByTagName('*').length > 60_000) throw new Error('页面内容过多，请使用原文件查看')
  return element
}

function color(node: Element | undefined) {
  const rgb = attr(child(child(node, 'solidFill'), 'srgbClr'), 'val')
  return rgb && /^[0-9a-f]{6}$/i.test(rgb) ? '#' + rgb : undefined
}

// Build React content only from visible runs. Field instructions, deleted
// revisions, embedded objects and hyperlink targets are never interpreted.
function contentReader(pkg: OfficePackage, part: string) {
  const links = pkg.relationships(part)
  let images = 0
  function image(node: Element) {
    const blip = node.getElementsByTagNameNS('*', 'blip')[0]
    const path = links.get(attr(blip, 'embed') ?? '')
    if (++images > 100) throw new Error('页面图片过多，请使用原文件查看')
    const src = path && pkg.image(path)
    return src ? <img src={src} alt="文档插图" loading="lazy" decoding="async" /> : <span className="office-missing-image">图片不可用</span>
  }
  function paragraph(node: Element, index: number) {
    const props = child(node, 'pPr')
    const heading = attr(child(props, 'pStyle'), 'val') ?? ''
    const Tag = /^(title|heading ?1|标题 ?1)$/i.test(heading) ? 'h1' : /^(heading|标题)/i.test(heading) ? 'h2' : 'p'
    const align = attr(child(props, 'jc'), 'val') ?? attr(props, 'algn')
    const runs = Array.from(node.children).flatMap(item => item.localName === 'hyperlink' ? Array.from(item.children) : [item])
    return <Tag key={index} style={{ textAlign: align === 'center' || align === 'ctr' ? 'center' : align === 'right' || align === 'r' ? 'right' : undefined }}>
      {runs.map((run, i) => {
        if (run.localName === 'br') return <br key={i} />
        if (run.localName !== 'r') return null
        const props = child(run, 'rPr')
        if (child(props, 'vanish')) return null
        const bold = child(props, 'b') || attr(props, 'b') === '1'
        return <span key={i} style={{ fontWeight: bold ? 600 : undefined, color: color(props) }}>
          {Array.from(run.children, (item, j) => {
            switch (item.localName) {
              case 't': return item.textContent
              case 'br': case 'cr': return '\n'
              case 'tab': return '\t'
              case 'drawing': return <span key={j}>{image(item)}</span>
            }
          })}
        </span>
      })}
    </Tag>
  }
  function table(node: Element, index: number) {
    return <table key={index}><tbody>{Array.from(node.children, (row, i) =>
      row.localName === 'tr' && <tr key={i}>{Array.from(row.children, (cell, j) =>
        cell.localName === 'tc' && <td key={j}>{Array.from((child(cell, 'txBody') ?? cell).children)
          .filter(p => p.localName === 'p').map(paragraph)}</td>)}</tr>)}</tbody></table>
  }
  return { image, paragraph, table }
}

function documentBody(pkg: OfficePackage) {
  const part = 'word/document.xml'
  const body = child(root(pkg, part, 'document'), 'body')
  if (!body) throw new Error('未找到文档正文')
  const read = contentReader(pkg, part)
  const blocks = Array.from(body.children).filter(item => item.localName === 'p' || item.localName === 'tbl')
  if (!blocks.length) throw new Error('没有可预览的正文')
  return <article className="office-word">{blocks.map((node, i) =>
    <ReviewBlock key={i} block={i + 1}>{node.localName === 'tbl' ? read.table(node, i) : read.paragraph(node, i)}</ReviewBlock>)}</article>
}

function readPresentation(pkg: OfficePackage) {
  const manifest = 'ppt/presentation.xml'
  const presentation = root(pkg, manifest, 'presentation')
  const slides = child(presentation, 'sldIdLst')
  const list = slides && Array.from(slides.children).filter(item => item.localName === 'sldId')
  if (!list?.length) throw new Error('未找到幻灯片')
  // Slide filenames and numeric IDs need not match the presentation order.
  const links = pkg.relationships(manifest)
  const parts = list.map(slide => links.get(attr(slide, 'id', true) ?? ''))
  const size = child(presentation, 'sldSz')
  const width = Number(attr(size, 'cx'))
  const height = Number(attr(size, 'cy'))
  return { count: parts.length, read: (page: number) => slideBody(pkg, parts[page], width, height) }
}

function slideBody(pkg: OfficePackage, part: string | undefined, width: number, height: number) {
  if (!part?.startsWith('ppt/slides/')) throw new Error('无法读取幻灯片')
  const content = child(root(pkg, part, 'sld'), 'cSld')
  const tree = child(content, 'spTree')
  if (!tree) throw new Error('未找到幻灯片内容')
  const read = contentReader(pkg, part)
  const items: { body: ReactNode; style?: CSSProperties }[] = []
  for (const shape of tree.children) {
    const props = child(shape, 'spPr')
    const tx = child(shape, 'txBody')
    const table = child(child(child(shape, 'graphic'), 'graphicData'), 'tbl')
    let body: ReactNode
    if (shape.localName === 'pic') body = read.image(shape)
    else if (table) body = read.table(table, 0)
    else if (tx) body = Array.from(tx.children).filter(p => p.localName === 'p').map(read.paragraph)
    else continue
    const transform = child(props ?? shape, 'xfrm')
    const off = child(transform, 'off'), ext = child(transform, 'ext')
    const x = Number(attr(off, 'x')) / width, y = Number(attr(off, 'y')) / height
    const w = Number(attr(ext, 'cx')) / width, h = Number(attr(ext, 'cy')) / height
    const pointSize = Number(attr(tx?.getElementsByTagNameNS('*', 'rPr')[0], 'sz')) / 100
    const font = pointSize * 12700 / width * 100
    const positioned = x >= 0 && x < 1 && y >= 0 && y < 1 && w > 0 && w <= 1.1 && h > 0 && h <= 1.1
    items.push({ body, style: positioned ? {
      left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%',
      background: color(props), fontSize: font > 0 && font < 15 ? font + 'cqw' : undefined,
    } : undefined })
  }
  // Template placeholders may inherit coordinates from a layout or master.
  // Keep reading order rather than overlaying them all at the origin.
  const positioned = width / height >= 0.3 && width / height <= 4 && items.every(item => item.style)
  return <article key={part} className={'office-slide' + (positioned ? ' is-positioned' : '')}
    style={positioned ? { aspectRatio: String(width / height), background: color(child(child(content, 'bg'), 'bgPr')) } : undefined}>
    {items.length === 0 && <p>此页没有可预览的文字、表格或图片。</p>}
    {items.map((item, i) => <div key={i} style={positioned ? item.style : undefined}>{item.body}</div>)}
  </article>
}

function problem(error: unknown) {
  const text = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message : '无法预览此文件'
  return <div role="alert" className="attachment-preview-state is-error">{text}</div>
}

export default function OfficeDocument({ pkg, kind }: Props) {
  const [page, setPage] = useState(0)
  const focus = useDocumentReview()?.focus
  const document = useMemo(() => {
    try {
      return kind === 'docx' ? { count: 1, read: () => documentBody(pkg) } : readPresentation(pkg)
    } catch (error) {
      return { count: 0, read: () => problem(error) }
    }
  }, [pkg, kind])
  useEffect(() => {
    const anchor = focus?.region.document
    if (kind === 'pptx' && anchor?.kind === 'pptx' && Number.isInteger(anchor.page) && anchor.page > 0 && anchor.page <= document.count) {
      setPage(anchor.page - 1)
    }
  }, [focus, kind, document.count])
  const body = useMemo(() => {
    try {
      const content = document.read(page)
      return kind === 'pptx' && document.count ? <ReviewPage kind="pptx" page={page + 1}>{content}</ReviewPage> : content
    } catch (error) { return problem(error) }
  }, [document, kind, page])
  return <section className="office-document">
    <div className="office-document-controls">
      <span>简化预览</span>
      {kind === 'pptx' && document.count > 0 && <>
        <button type="button" className="button button-quiet button-sm" disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
        <span aria-live="polite">{page + 1} / {document.count}</span>
        <button type="button" className="button button-quiet button-sm" disabled={page + 1 >= document.count} onClick={() => setPage(page + 1)}>下一页</button>
      </>}
    </div>
    <div key={page} className="office-document-scroll">{body}</div>
  </section>
}
