import { normalizeStoragePath } from './storage-contract'
import type { StorageUploadOptions } from './storage-contract'

export { normalizeStoragePath } from './storage-contract'

export type StorageUploadEntry = { file: File; relativePath: string }

export function extractFileListEntries(files: FileList): StorageUploadEntry[] {
  return Array.from(files, file => ({ file, relativePath: file.webkitRelativePath || file.name }))
}

async function readDroppedEntry(entry: FileSystemEntry, parent: string, files: StorageUploadEntry[]): Promise<void> {
  const relativePath = `${parent}${entry.name}`
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
    files.push({ file, relativePath })
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // Browsers can expose large directories in multiple batches.
    while (true) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      if (batch.length === 0) break
      for (const child of batch) await readDroppedEntry(child, `${relativePath}/`, files)
    }
  }
}

export async function extractDroppedEntries(dataTransfer: DataTransfer): Promise<StorageUploadEntry[]> {
  // Capture every handle while the drop event still grants access to its data.
  const items = Array.from(dataTransfer.items).filter(item => item.kind === 'file').map(item => {
    const entry = item.webkitGetAsEntry?.()
    return { entry, file: entry ? null : item.getAsFile() }
  })
  if (!items.length) return extractFileListEntries(dataTransfer.files)
  const files: StorageUploadEntry[] = []
  for (const { entry, file } of items) {
    if (entry) await readDroppedEntry(entry, '', files)
    else if (file) files.push({ file, relativePath: file.webkitRelativePath || file.name })
  }
  return files
}

export type StorageUploadStatus = 'queued' | 'uploading' | 'completed' | 'failed' | 'cancelled'

export type StorageUploadItem = Readonly<{
  id: string
  volumeId: string
  path: string
  relativePath: string
  name: string
  status: StorageUploadStatus
  loaded: number
  total: number
  bytesPerSecond: number
  error?: string
}>

type UploadTask = {
  item: StorageUploadItem
  file?: File
  overwrite?: boolean
  identityKey?: string
}

type UploadApi = {
  readonly identityKey?: string
  uploadStorageFile(volumeId: string, path: string, file: File, options: StorageUploadOptions): Promise<unknown>
}

export class StorageUploadQueue {
  private readonly tasks = new Map<string, UploadTask>()
  private readonly pending = new Set<UploadTask>()
  private readonly active = new Map<string, AbortController>()
  private readonly listeners = new Set<() => void>()
  private snapshot: readonly StorageUploadItem[] = []
  private nextId = 0

  constructor(private readonly api: UploadApi, private readonly concurrency = 3) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('上传并发数必须为正整数。')
  }

  readonly getSnapshot = (): readonly StorageUploadItem[] => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  enqueue(volumeId: string, basePath: string, entries: readonly StorageUploadEntry[], options: { overwrite?: boolean } = {}): string[] {
    const base = normalizeStoragePath(basePath)
    const tasks = entries.map(({ file, relativePath }): UploadTask => {
      if (/^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(relativePath)) throw new Error('文件的相对路径不能超出目标文件夹。')
      const suffix = normalizeStoragePath(relativePath)
      if (suffix === '/') throw new Error('文件缺少相对路径。')
      return {
        file,
        overwrite: options.overwrite,
        identityKey: this.api.identityKey,
        item: {
          id: String(++this.nextId), volumeId, path: `${base === '/' ? '' : base}${suffix}`, relativePath,
          name: file.name, status: 'queued', loaded: 0, total: file.size, bytesPerSecond: 0,
        },
      }
    })
    for (const task of tasks) {
      this.tasks.set(task.item.id, task)
      this.pending.add(task)
    }
    if (tasks.length) {
      this.publish()
      this.pump()
    }
    return tasks.map(task => task.item.id)
  }

  cancel(id: string): boolean {
    const task = this.tasks.get(id)
    if (!task || (task.item.status !== 'queued' && task.item.status !== 'uploading')) return false
    this.pending.delete(task)
    task.item = { ...task.item, status: 'cancelled', bytesPerSecond: 0 }
    this.active.get(id)?.abort()
    this.publish()
    return true
  }

  retry(id: string, options: { overwrite?: boolean } = {}): boolean {
    const task = this.tasks.get(id)
    if (!task || (task.item.status !== 'failed' && task.item.status !== 'cancelled')) return false
    if (task.identityKey !== this.api.identityKey) return false
    task.overwrite = options.overwrite ?? task.overwrite
    task.item = { ...task.item, status: 'queued', loaded: 0, bytesPerSecond: 0, error: undefined }
    this.pending.add(task)
    this.publish()
    this.pump()
    return true
  }

  remove(id: string): boolean {
    const task = this.tasks.get(id)
    if (!task || task.item.status === 'uploading' || task.item.status === 'queued') return false
    this.tasks.delete(id)
    this.publish()
    return true
  }

  private publish(): void {
    this.snapshot = Array.from(this.tasks.values(), task => task.item)
    for (const listener of this.listeners) listener()
  }

  private pump(): void {
    for (const task of this.pending) {
      if (this.active.size >= this.concurrency) break
      if (this.active.has(task.item.id) || !task.file) continue
      this.pending.delete(task)
      const controller = new AbortController()
      this.active.set(task.item.id, controller)
      void this.upload(task, task.file, controller)
    }
  }

  private async upload(task: UploadTask, file: File, controller: AbortController): Promise<void> {
    const { id, volumeId, path } = task.item
    const { signal } = controller
    const started = performance.now()
    task.item = { ...task.item, status: 'uploading' }
    this.publish()
    try {
      await Promise.resolve()
      if (signal.aborted) return
      if (task.identityKey !== this.api.identityKey) throw new Error('账户已变化，请重新添加上传文件。')
      await this.api.uploadStorageFile(volumeId, path, file, {
        overwrite: task.overwrite,
        signal,
        onProgress: (loaded, total) => {
          if (signal.aborted || task.item.status !== 'uploading') return
          const elapsed = performance.now() - started
          task.item = { ...task.item, loaded, total, bytesPerSecond: elapsed > 0 ? loaded * 1000 / elapsed : 0 }
          this.publish()
        },
      })
      if (!signal.aborted) {
        task.item = { ...task.item, status: 'completed', loaded: file.size, total: file.size, bytesPerSecond: 0 }
        task.file = undefined
      }
    } catch (error) {
      if (!signal.aborted) {
        task.item = { ...task.item, status: 'failed', bytesPerSecond: 0, error: error instanceof Error ? error.message : String(error) }
      }
    } finally {
      this.active.delete(id)
      this.publish()
      this.pump()
    }
  }
}
