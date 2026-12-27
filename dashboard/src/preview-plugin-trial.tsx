import { useEffect, useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { UIButton } from '@/components/ui'
import { readPreviewBytes } from './attachment-preview'
import { PersonalPluginFrame } from './personal-plugin-frame'
import { usePersonalPlugins } from './personal-plugin-context'
import { maxPluginZipBytes, pluginMatches, type PreviewPluginDetail } from './preview-plugin-contract'
import { Modal, Notice } from './ui'
import { errorMessage } from './use-platform'

type TrialProps = { source: File | string; close: () => void }
type Inspection = { plugin: PreviewPluginDetail; file: Blob; expectedSha256?: string }
type Sample = { bytes: Uint8Array; name: string; mime: string }

export function PreviewPluginTrial({ source, close }: TrialProps) {
  const state = usePersonalPlugins()
  const api = state?.api
  const [installed] = useState(state?.plugins ?? [])
  const [inspection, setInspection] = useState<Inspection>()
  const [sample, setSample] = useState<Sample>()
  const [error, setError] = useState('')
  const [sampleError, setSampleError] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const read = useRef(0)
  useEffect(() => {
    if (!api) return
    const request = new AbortController()
    const { signal } = request
    const inspect = async () => {
      const file = typeof source === 'string'
        ? new Blob([await readPreviewBytes(source, signal, maxPluginZipBytes)], { type: 'application/zip' })
        : source
      if (file.size > maxPluginZipBytes) throw new Error('插件包不能超过 2 MiB。')
      const plugin = await api.inspectPreviewPlugin(file, signal)
      const expectedSha256 = installed.find(item => item.id === plugin.id)?.sha256
      return { plugin, file, expectedSha256 }
    }
    inspect().then(value => { if (!signal.aborted) setInspection(value) },
      cause => { if (!signal.aborted) setError(errorMessage(cause)) })
    return () => request.abort()
  }, [source, api, installed])

  const plugin = inspection?.plugin
  const current = installed.find(item => item.id === plugin?.id)
  const alreadyInstalled = plugin && current?.sha256 === plugin.sha256
  async function preview(file: File) {
    const version = ++read.current
    setSampleError('')
    setSample(undefined)
    if (!plugin || !pluginMatches(plugin, file)) {
      setSampleError('请选择支持的文件格式，最大 16 MiB。')
      return
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (version === read.current) setSample({ bytes, name: file.name, mime: file.type })
    } catch (cause) {
      if (version === read.current) setSampleError(errorMessage(cause))
    }
  }
  async function install() {
    if (!inspection || !state || busy || alreadyInstalled) return
    setBusy(true)
    setError('')
    try {
      const saved = await state.api.installPreviewPlugin(inspection.file, inspection.plugin.sha256, inspection.expectedSha256)
      state.changed(saved.id, saved)
      close()
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }
  return <Modal wide={!!sample} title="试用预览插件" className="plugin-trial" close={close} preventClose={busy}>
    <div className="plugin-trial-body">
      {!error && !inspection && <span role="status">正在检查插件包…</span>}
      {plugin && <>
        <div className="plugin-trial-info">
          <strong><bdi>{plugin.name}</bdi> · v{plugin.version}</strong>
          <span>{plugin.id} · {plugin.extensions.map(ext => '.' + ext).join('、')}</span>
          <details><summary>查看包摘要</summary><code>SHA-256 {plugin.sha256}</code></details>
        </div>
        <p>仅安装到你的账号。插件可以读取交给它预览的文件，请确认来源可信。试用时请选择不含敏感信息的样例。</p>
        {current && !alreadyInstalled && <Notice tone="warning">将替换 {current.name} v{current.version}，保留当前{current.enabled ? '启用' : '停用'}状态。</Notice>}
        <div className="plugin-trial-sample">
          <input type="file" hidden ref={input} aria-label="样例文件"
            accept={plugin.extensions.map(ext => '.' + ext).join(',')}
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void preview(file)
            }} />
          <UIButton size="sm" variant="outline" onClick={() => input.current?.click()} disabled={busy}>
            <FileUp size={14} />{sample ? '更换样例' : '选择样例试用'}
          </UIButton>
          <span>{sample ? sample.name : '样例只在当前浏览器中读取'}</span>
        </div>
        {sampleError && <Notice tone="error">{sampleError}</Notice>}
        {sample && <div className="plugin-trial-stage">
          <PersonalPluginFrame {...sample} html={plugin.html} title="试用 · 个人预览插件" />
        </div>}
      </>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
    <div className="dialog-actions">
      <UIButton variant="outline" disabled={busy} onClick={close}>{alreadyInstalled || !plugin ? '关闭' : '取消'}</UIButton>
      {plugin && <UIButton onClick={() => void install()} disabled={busy || alreadyInstalled}>
        {busy ? '安装中…' : alreadyInstalled ? '已安装此版本' : current ? '确认替换' : '确认安装'}
      </UIButton>}
    </div>
  </Modal>
}
