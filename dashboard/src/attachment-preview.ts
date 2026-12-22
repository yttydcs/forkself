import { formatConfigurationJSON } from './configuration-editor-format'
import type { MessageAttachment } from './types'

const rasterTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const audioTypes = new Set(['audio/mpeg', 'audio/wav', 'audio/wave', 'audio/ogg'])
const codeExtensions = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'html', 'htm', 'css', 'scss', 'less', 'vue', 'svelte',
  'py', 'go', 'rs', 'rb', 'php', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'sql', 'sh', 'bash',
  'zsh', 'ps1', 'bat', 'cmd', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'properties', 'diff', 'patch',
])
export const maxTextBytes = 1 << 20
export const maxPdfBytes = 16 << 20
const maxFormattedChars = 128 * 1024

export function validAssetId(id: string) {
  return /^[\w.-]{1,128}$/.test(id) && id !== '.' && id !== '..'
}

export function mediaTypeOf(att: MessageAttachment) {
  return att.mediaType?.split(';', 1)[0].trim().toLowerCase() ?? ''
}

// Only the controller's detected type can opt a file into a binary renderer.
// A name may refine a text format, but never authorize an image, media or PDF.
export function deliveredPreview(att: MessageAttachment) {
  const mime = mediaTypeOf(att)
  const name = att.name?.toLowerCase() ?? ''
  if (mime === 'image/svg+xml' || name.endsWith('.svg')) return
  if (att.previewable && rasterTypes.has(mime)) return 'image'
  if (mime === 'application/zip' && name.endsWith('.zip')) return 'archive'
  if (audioTypes.has(mime)) return 'audio'
  if (mime === 'application/ogg') return name.endsWith('.ogv') ? 'video' : 'audio'
  if (mime === 'video/mp4' || mime === 'video/webm') return /\.(m4a|weba)$/.test(name) ? 'audio' : 'video'
  if (att.size === undefined || !Number.isSafeInteger(att.size) || att.size < 0) return
  if (mime === 'application/pdf') return att.size > 0 && att.size <= maxPdfBytes ? 'pdf' : undefined
  if (att.size > maxTextBytes) return

  const ext = /\.([a-z0-9]+)$/.exec(name)?.[1] ?? ''
  const generic = !mime || mime === 'application/octet-stream'
  if (!generic && !mime.startsWith('text/') &&
    !/^application\/(?:json|[a-z0-9.-]+\+json|(?:x-)?(?:yaml|javascript|ndjson|jsonl)|xml|toml)$/.test(mime)) return
  if (ext === 'csv' || mime === 'text/csv') return 'csv'
  if (ext === 'tsv' || mime === 'text/tab-separated-values') return 'tsv'
  if (/^(?:jsonl|ndjson)$/.test(ext) || /\/(?:x-)?(?:ndjson|jsonl)$/.test(mime)) return 'jsonl'
  if (ext === 'json' || /[/+]json$/.test(mime)) return 'json'
  if (codeExtensions.has(ext) || /\/(?:x-)?(?:javascript|typescript|html|css|xml|yaml|toml)$/.test(mime)) return 'code'
  if (/^(?:md|markdown|mdx)$/.test(ext) || /^text\/(?:x-)?markdown$/.test(mime)) return 'markdown'
  if (!generic || /^(?:txt|log)$/.test(ext)) return 'text'
}

export type PreviewKind = ReturnType<typeof deliveredPreview>

// Keep explicit delimiters, quoted line breaks and empty fields. Stop before
// building an unbounded cell matrix from even a small all-delimiter file.
function parseTable(source: string, delimiter: string) {
  const rows: string[][] = []
  let row: string[] = []
  let truncated = false
  let cell = ''
  let quoted = false
  let closed = false
  for (let i = 0; i <= source.length; i++) {
    const ch = source[i]
    if (quoted) {
      if (ch === undefined) return null
      if (ch !== '"') cell += ch
      else if (source[i + 1] === '"') {
        cell += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (ch === delimiter || ch === '\r' || ch === '\n' || ch === undefined) {
      if (row.length < 40) row.push(cell)
      else truncated = true
      cell = ''
      closed = false
      if (ch === delimiter) continue
      rows.push(row)
      if (ch === '\r' && source[i + 1] === '\n') i++
      if (rows.length === 200 || i >= source.length - 1) {
        return { rows, truncated: truncated || i < source.length - 1 }
      }
      row = []
    } else if (closed) return null
    else if (ch === '"' && !cell) quoted = true
    else cell += ch
  }
  return null
}

export function formatPreview(kind: PreviewKind, source: string) {
  if (!source.trim()) return
  if (kind === 'csv' || kind === 'tsv') {
    const table = parseTable(source, kind === 'csv' ? ',' : '\t')
    return table ? { table } : { notice: '表格格式有误，已显示原文。' }
  }
  if (source.length > maxFormattedChars) return
  if (kind === 'markdown') return { markdown: true }
  if (kind === 'json' || kind === 'jsonl') {
    try {
      if (kind === 'json') return { formatted: formatConfigurationJSON(source) }
      let formatted = ''
      for (const line of source.split(/\r?\n/)) {
        if (!line.trim()) continue
        const value = formatConfigurationJSON(line)
        if (formatted.length + value.length + 2 > maxTextBytes) throw new RangeError()
        formatted += (formatted ? '\n\n' : '') + value
      }
      return { formatted }
    } catch (error) {
      if (error instanceof RangeError) return { notice: '内容过于复杂，已显示原文。' }
      if (error instanceof SyntaxError) return { notice: 'JSON 格式有误，已显示原文。' }
      throw error
    }
  }
}

export async function readPreviewBytes(url: string, signal: AbortSignal, limit: number, accept?: string) {
  const response = await fetch(url, {
    method: 'GET', credentials: 'include', redirect: 'error', cache: 'no-store', signal,
    headers: accept ? { Accept: accept } : undefined,
  })
  if (!response.ok || !response.body) throw new Error('无法读取文件')
  const reader = response.body.getReader()
  try {
    if (accept && response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== accept) {
      throw new Error('预览文件类型不匹配')
    }
    let data = new Uint8Array(0)
    let bytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const next = bytes + value.byteLength
      if (next > limit) throw new Error('超出预览大小限制')
      if (next > data.length) {
        const buffer = new Uint8Array(Math.min(limit, Math.max(next, data.length * 2)))
        buffer.set(data)
        data = buffer
      }
      data.set(value, bytes)
      bytes = next
    }
    return data.subarray(0, bytes)
  } finally {
    await reader.cancel()
  }
}
