import type { CloudSkillFileEntry, CloudSkillLimits, ParsedCloudSkillZip } from './cloud-skill-contract'
import { normalizeCloudSkillSlug, parseSkillFrontmatterClient } from './cloud-skill-contract'
import { encodeFileToBase64, formatAttachmentSize } from './composer-helpers'

export const skillEntryPath = 'SKILL.md'
const utf8 = new TextEncoder()

export function skillTextFile(path: string, content: string, executable = defaultExecutable(path)): CloudSkillFileEntry {
  return { path, content, size: utf8.encode(content).length, sha256: '', isText: true, executable }
}

function defaultExecutable(path: string): boolean {
  const lower = path.toLowerCase()
  const filename = lower.split('/').at(-1)!
  return lower.startsWith('scripts/') && (/\.(sh|py|pl|rb)$/.test(filename) || !filename.includes('.'))
}

export function normalizeSkillFilePath(path: string): string {
  const trimmed = path.trim()
  return trimmed.toLowerCase() === 'skill.md' ? skillEntryPath : trimmed
}

export function validateSkillPackage(files: readonly Pick<CloudSkillFileEntry, 'path' | 'size'>[], limits: CloudSkillLimits) {
  if (files.length > limits.maxFiles) throw new Error('Skill 包最多包含 ' + limits.maxFiles + ' 个文件。')
  if (files.reduce((total, file) => total + file.size, 0) > limits.maxBundleBytes) {
    throw new Error('Skill 包不能超过 ' + formatAttachmentSize(limits.maxBundleBytes) + '。')
  }
  const paths = new Set<string>()
  for (const { path } of files) {
    const parts = path.split('/')
    if (utf8.encode(path).length > 240 || parts.length > 6 || /[\p{Cc}<>:"|?*\\]/u.test(path) || parts.some(part =>
      !part || part !== part.trim() || part.endsWith('.') || utf8.encode(part).length > 120 || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )) throw new Error('文件路径「' + path + '」无效。请使用安全的相对路径，例如 references/guide.md。')
    const key = path.toLowerCase()
    if (paths.has(key)) throw new Error('文件路径「' + path + '」已存在。')
    paths.add(key)
  }
  for (const { path } of files) {
    const parts = path.toLowerCase().split('/')
    parts.pop()
    while (parts.length) {
      if (paths.has(parts.join('/'))) throw new Error('文件路径「' + path + '」与包内文件夹冲突。')
      parts.pop()
    }
  }
}

export function verifySkillEntry(files: readonly CloudSkillFileEntry[]): CloudSkillFileEntry & { content: string } {
  const entry = files.find(file => file.path === skillEntryPath)
  if (!entry?.isText || typeof entry.content !== 'string') throw new Error('Skill 包需要一个 UTF-8 文本入口 SKILL.md。')
  return { ...entry, content: entry.content }
}

export async function readSkillFiles(input: readonly File[], folder: boolean, limits: CloudSkillLimits, existing: readonly CloudSkillFileEntry[] = []) {
  const relative = input.map(file => folder ? file.webkitRelativePath : file.name)
  const root = folder ? relative[0]?.split('/')[0] ?? '' : ''
  if (folder && (!root || relative.some(path => !path.startsWith(root + '/')))) throw new Error('无法读取文件夹的相对路径，请重新选择文件夹。')
  const paths = relative.map(path => normalizeSkillFilePath(folder ? path.slice(root.length + 1) : path))
  validateSkillPackage([...existing, ...input.map((file, index) => ({ path: paths[index], size: file.size }))], limits)
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const files = await Promise.all(input.map(async (file, index): Promise<CloudSkillFileEntry> => {
    const path = paths[index]
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!bytes.includes(0)) {
      try {
        return skillTextFile(path, decoder.decode(bytes))
      } catch (caught) {
        if (!(caught instanceof TypeError)) throw caught
      }
    }
    return { path, size: file.size, sha256: '', isText: false, contentBase64: await encodeFileToBase64(file), executable: defaultExecutable(path) }
  }))
  return { root, files }
}

export function makeFolderDraft(root: string, files: CloudSkillFileEntry[], limits: CloudSkillLimits): ParsedCloudSkillZip {
  const packageFiles = files.some(file => file.path === skillEntryPath) ? files : [skillTextFile(skillEntryPath, ''), ...files]
  validateSkillPackage(packageFiles, limits)
  const frontmatter = parseSkillFrontmatterClient(verifySkillEntry(packageFiles).content.replace(/^\uFEFF/, ''))
  return { name: frontmatter.name || root, slug: normalizeCloudSkillSlug(frontmatter.name || root), description: frontmatter.description, files: packageFiles }
}
