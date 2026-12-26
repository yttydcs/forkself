import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import type { CloudSkillDetail, CloudSkillFileEntry, CloudSkillSummary } from './cloud-skill-contract'
import { CloudSkillWorkbench } from './cloud-skills-workbench'
import { Composer } from './composer'
import { buildCloudSkillTokens, extractReferencedCloudSkillIds, extractReferencedSkillIds, mergeComposerTokens } from './composer-helpers'
import { ConfigurationWorkspace } from './configuration-workspace'
import { Conversation } from './conversation'
import { NewConversationPage } from './new-conversation'
import type { Machine, Project, Session, Token } from './types'

vi.mock('./configuration-content-editor', () => ({
  ConfigurationContentEditor: ({ value, onChange, disabled, readOnly }: { value: string; onChange: (text: string) => void; disabled?: boolean; readOnly?: boolean }) =>
    <textarea aria-label="Skill 文件内容" value={value} onChange={event => onChange(event.target.value)} disabled={disabled} readOnly={readOnly} />,
}))

const time = '2026-12-05T00:00:00Z'
const limits = { maxBundleBytes: 8 * 1024 * 1024, maxFiles: 64 }
const libraryLimits = { maxAssetBytes: 1000, maxConfigurationBytes: 1000, maxAccountBytes: 1000, maxAssets: 10, maxConfigurations: 10 }
const entryFile = { path: 'SKILL.md', isText: true, content: '# Skill\n', size: 8, sha256: '' }
const personal: CloudSkillDetail = {
  id: 'personal-audit', ownerId: 'user-1', scope: 'personal', canEdit: true, name: '发布巡检', slug: 'release-audit',
  description: '核对生产发布步骤', fileCount: 1, files: [entryFile], size: 8, hasScripts: false, skillBundle: false, version: 2,
  createdAt: time, updatedAt: time,
}
const bundled: CloudSkillDetail = {
  ...personal,
  official: {
    key: 'official-skill:release-audit', repo: '', branch: '', path: '', protected: true,
    autoUpdate: true, syncToNode: true, locallyModified: false, updateAvailable: false,
  },
}
const shared: CloudSkillDetail = {
  ...personal, id: 'shared-audit', scope: 'project', projectId: 'ops', projectName: '平台运维', canEdit: false,
  name: '节点巡检', slug: 'node-audit', description: '采集节点状态', fileCount: 2, hasScripts: true,
  files: [entryFile, textFile('scripts/check.py', 'print("ok")', true)],
}
const editableProject: Project = { id: 'write', name: '发布项目', ownerId: 'user-1', createdAt: time, updatedAt: time, myRole: 'editor' }
const viewerProject: Project = { ...editableProject, id: 'ops', name: '平台运维', myRole: 'viewer' }
const capabilities = { prompt: true, interrupt: true, permissions: false, resume: true, steer: false, inspect: false }
const acpMachine: Machine = {
  id: 'machine', ownerId: 'user-1', name: '本机', os: 'linux', arch: 'amd64', version: '1', instanceId: 'instance',
  capacity: 2, roots: ['/workspace'], harnesses: [{ id: 'claude', name: 'Claude', protocol: 'acp', available: true, capabilities }],
  lastSeen: time, online: true, revoked: false,
}

function textFile(path: string, content: string, executable = false): CloudSkillFileEntry {
  return { path, size: new TextEncoder().encode(content).length, sha256: '', isText: true, content, executable }
}

function fixture(skills = [personal, shared]) {
  const api = new PlatformApi()
  const onSaved = vi.fn()
  const onDeleted = vi.fn()
  const onSelect = vi.fn()
  const create = vi.spyOn(api, 'createCloudSkill').mockImplementation(async input => ({
    ...personal, id: 'created', version: 1, name: input.name, slug: input.slug, description: input.description!,
    ...(input.projectId ? { scope: 'project', projectId: input.projectId } : {}),
    fileCount: input.files!.length,
    files: input.files!.map(file => file.content !== undefined
      ? textFile(file.path, file.content, file.executable)
      : { path: file.path, isText: false, contentBase64: file.contentBase64, size: 2, sha256: '' }),
  }))
  return { api, create, onSaved, onDeleted, onSelect, props: { api, skills, limits, projects: [editableProject, viewerProject], onSaved, onDeleted, onSelect } }
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } })
}
function addFile(path: string, content: string) {
  click('新建文件')
  const dialog = screen.getByRole('dialog', { name: '新建文件' })
  fireEvent.change(within(dialog).getByLabelText('相对路径'), { target: { value: path } })
  fireEvent.click(within(dialog).getByRole('button', { name: '创建文件' }))
  change('Skill 文件内容', content)
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Unexpected cloud skill fixture request.'))))
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('CloudSkillWorkbench', () => {
  it('groups personal and shared skills, copies the slug, and filters by all displayed fields', async () => {
    const { props } = fixture()
    const clipboard = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } })
    try {
      const view = render(<CloudSkillWorkbench {...props} />)
      const personalGroup = screen.getByRole('region', { name: '个人云端 Skill' })
      const projectGroup = screen.getByRole('region', { name: '项目共享 Skill' })
      expect(within(personalGroup).getByText(personal.description)).toBeTruthy()
      expect(within(projectGroup).getByText('平台运维')).toBeTruthy()
      expect(within(projectGroup).getByText('只读')).toBeTruthy()
      expect(within(projectGroup).getByText('含脚本')).toBeTruthy()
      expect(within(projectGroup).queryByRole('button', { name: '删除 节点巡检' })).toBeNull()
      click('复制 $release-audit')
      expect(clipboard).toHaveBeenCalledWith('$release-audit')
      expect(await screen.findByText('已复制 $release-audit')).toBeTruthy()
      for (const filter of ['$node-audit', '节点巡检', '采集节点', '平台运维']) {
        view.rerender(<CloudSkillWorkbench {...props} filter={filter} />)
        expect(within(personalGroup).queryByRole('article')).toBeNull()
        expect(within(projectGroup).getByRole('article')).toBeTruthy()
      }
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('creates one package with synchronized metadata, a script and a reference', async () => {
    const { props, create, onSaved } = fixture()
    const onDirtyChange = vi.fn()
    const onBusyChange = vi.fn()
    render(<CloudSkillWorkbench {...props} onDirtyChange={onDirtyChange} onBusyChange={onBusyChange} />)
    click('新建 Skill')
    change('Skill 名称', 'Release Audit')
    expect((screen.getByLabelText('调用指令') as HTMLInputElement).value).toBe('release-audit')
    change('调用指令', 'release-check')
    change('Skill 名称', '线上发布巡检')
    change('用途简介', '核对线上发布步骤')
    fireEvent.click(screen.getByRole('button', { name: /归属范围.*个人私有/ }))
    expect(screen.queryByRole('option', { name: '项目共享 · 平台运维' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: '项目共享 · 发布项目' }))
    change('Skill 文件内容', '# 验收步骤\n')
    addFile('scripts/check.py', 'print("ready")')
    expect((screen.getByRole('switch', { name: /可执行/ }) as HTMLInputElement).checked).toBe(true)
    addFile('references/doc.md', '# 发布说明')
    click('插入平台变量')
    const fileList = within(screen.getByRole('complementary', { name: '包内文件' })).getAllByRole('listitem')
    expect(fileList.map(item => within(item).getByRole('button').getAttribute('aria-label'))).toEqual(['SKILL.md', 'references/doc.md', 'scripts/check.py'])
    expect(onDirtyChange).toHaveBeenCalledWith(true)
    click('保存 Skill')
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 'created' })))
    expect(onBusyChange).toHaveBeenCalledWith(true)
    expect(onBusyChange).toHaveBeenLastCalledWith(false)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(create).toHaveBeenCalledWith({
      name: '线上发布巡检', slug: 'release-check', description: '核对线上发布步骤', projectId: 'write',
      files: [
        { path: 'SKILL.md', executable: false, content: '---\nname: release-check\ndescription: 核对线上发布步骤\n---\n\n# 验收步骤\n' },
        { path: 'scripts/check.py', executable: true, content: 'print("ready")' },
        { path: 'references/doc.md', executable: false, content: '# 发布说明 {{platform.origin}}' },
      ],
    }, expect.any(AbortSignal))
  })

  it('previews a parsed ZIP draft and saves its binary payload intact', async () => {
    const { props, api, create } = fixture()
    const parse = vi.spyOn(api, 'parseCloudSkillZip').mockResolvedValue({
      name: '从压缩包导入', slug: 'zip-import', description: '查看导入的附件',
      files: [entryFile, { path: 'assets/stamp.png', size: 2, sha256: 'image-hash', isText: false, contentBase64: 'AAE=' }],
    })
    render(<CloudSkillWorkbench {...props} />)
    fireEvent.change(screen.getByLabelText('导入 Skill 压缩包'), { target: { files: [new File(['PK'], 'skill.zip', { type: 'application/zip' })] } })
    await screen.findByRole('heading', { name: '新建 Skill' })
    expect(parse).toHaveBeenCalledWith('UEs=', expect.any(AbortSignal))
    expect(create).not.toHaveBeenCalled()
    click('assets/stamp.png')
    expect(screen.getByText('二进制附件将原样打包下发至节点目录。')).toBeTruthy()
    click('保存 Skill')
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      name: '从压缩包导入',
      files: expect.arrayContaining([{ path: 'assets/stamp.png', contentBase64: 'AAE=', executable: false }]),
    }), expect.any(AbortSignal)))
  })

  it('strips the selected folder root and keeps UTF-8 and binary files', async () => {
    const { props, create } = fixture()
    const makeFile = (data: BlobPart, relative: string) => {
      const file = new File([data], relative.split('/').at(-1)!)
      Object.defineProperty(file, 'webkitRelativePath', { value: relative })
      return file
    }
    render(<CloudSkillWorkbench {...props} />)
    fireEvent.change(screen.getByLabelText('导入 Skill 文件夹'), { target: { files: [
      makeFile('---\nname: check-status\ndescription: 检查状态\n---\n# 状态', 'bundle/skill.md'),
      makeFile('部署说明', 'bundle/references/check.md'),
      makeFile(new Uint8Array([0, 1]), 'bundle/assets/data.dat'),
    ] } })
    await screen.findByRole('heading', { name: '新建 Skill' })
    expect((screen.getByLabelText('调用指令') as HTMLInputElement).value).toBe('check-status')
    expect((screen.getByLabelText('用途简介') as HTMLInputElement).value).toBe('检查状态')
    await waitFor(() => expect(screen.getByRole('button', { name: '保存 Skill' }).matches(':disabled')).toBe(false))
    click('保存 Skill')
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      files: expect.arrayContaining([
        expect.objectContaining({ path: 'SKILL.md' }),
        expect.objectContaining({ path: 'references/check.md', content: '部署说明' }),
        expect.objectContaining({ path: 'assets/data.dat', contentBase64: 'AAE=' }),
      ]),
    }), expect.any(AbortSignal)))
  })

  it('blocks unsafe file paths and retains the saved version and draft after a conflict', async () => {
    const { props, api } = fixture()
    vi.spyOn(api, 'cloudSkill').mockResolvedValue(personal)
    const update = vi.spyOn(api, 'updateCloudSkill').mockRejectedValue(new ApiError('Skill 版本已变化。', 409))
    render(<CloudSkillWorkbench {...props} selectedId={personal.id} />)
    await screen.findByRole('heading', { name: personal.name })
    click('新建文件')
    change('相对路径', '../escape.md')
    click('创建文件')
    expect(screen.getByRole('alert').textContent).toContain('路径')
    click('取消')
    change('用途简介', '保留巡检草稿')
    click('保存 Skill')
    expect((await screen.findByRole('alert')).textContent).toContain('当前草稿已保留')
    expect((screen.getByLabelText('用途简介') as HTMLInputElement).value).toBe('保留巡检草稿')
    expect(update).toHaveBeenCalledWith(personal.id, expect.objectContaining({ expectedVersion: 2 }), expect.any(AbortSignal))
  })

  it('keeps follow eligibility from both responses and only follows after confirmation with the current version', async () => {
    const candidate = { ...personal, canFollowOfficial: true }
    const { props, api, onSaved } = fixture([candidate])
    const followed = { ...bundled, version: candidate.version + 1 }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ skills: [candidate, { ...shared, canFollowOfficial: 'true' }], limits }))
      .mockResolvedValueOnce(Response.json({ skill: candidate }))
      .mockResolvedValueOnce(Response.json({ skill: followed }))
    vi.stubGlobal('fetch', fetcher)
    const { skills } = await api.cloudSkills()
    expect(skills.map(s => s.canFollowOfficial)).toEqual([true, undefined])
    render(<CloudSkillWorkbench {...props} skills={skills} selectedId={candidate.id} />)
    const follow = await screen.findByRole('button', { name: '跟随官方版本' })
    fireEvent.click(follow)
    const dialog = screen.getByRole('dialog', { name: '跟随官方版本？' })
    expect(dialog.textContent).toMatch(/ID 和文件.*自动接收官方更新.*受保护.*停用/)
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(fetcher).toHaveBeenCalledTimes(2)
    fireEvent.click(follow)
    click('确认跟随')
    await screen.findByRole('switch', { name: '随平台更新' })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher.mock.calls[2][0]).toMatch(/\/cloud-skills\/personal-audit\/official$/)
    expect(fetcher.mock.calls[2][1].method).toBe('POST')
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ action: 'follow', expectedVersion: candidate.version })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: candidate.id, version: followed.version }))
    expect(screen.queryByRole('button', { name: '跟随官方版本' })).toBeNull()
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull()
  })

  it('rejects follow responses that leave the personal copy unprotected', async () => {
    const { api } = fixture()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ skill: personal })))
    await expect(api.updateOfficialSkill(personal.id, { action: 'follow', expectedVersion: personal.version }))
      .rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it.each([
    personal,
    { ...personal, canFollowOfficial: false },
    { ...shared, canEdit: true, canFollowOfficial: true },
    { ...personal, canEdit: false, canFollowOfficial: true },
    { ...personal, integrationKey: 'integration', canFollowOfficial: true },
    { ...personal, storageBinding: { volumeId: 'volume', path: 'folder' }, canFollowOfficial: true },
    { ...bundled, canFollowOfficial: true },
  ])('never infers follow eligibility from a name or a different scope (#%#)', async skill => {
    const { props, api } = fixture([{ ...personal, canFollowOfficial: true }])
    vi.spyOn(api, 'cloudSkill').mockResolvedValue(skill)
    render(<CloudSkillWorkbench {...props} selectedId={skill.id} />)
    await screen.findByRole('heading', { name: skill.name })
    expect(screen.queryByRole('button', { name: '跟随官方版本' })).toBeNull()
  })

  it('leaves unsaved personal files untouched even if the saved copy could follow', async () => {
    const { props, api } = fixture([personal])
    vi.spyOn(api, 'cloudSkill').mockResolvedValue({ ...personal, canFollowOfficial: true })
    const update = vi.spyOn(api, 'updateOfficialSkill')
    render(<CloudSkillWorkbench {...props} selectedId={personal.id} />)
    const follow = await screen.findByRole('button', { name: '跟随官方版本' })
    change('Skill 文件内容', '我的草稿')
    expect(follow.hasAttribute('disabled')).toBe(true)
    fireEvent.click(follow)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(update).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Skill 文件内容') as HTMLTextAreaElement).value).toBe('我的草稿')
  })

  it('can stop platform updates without disabling the skill or native sync', async () => {
    const { props, api } = fixture([bundled])
    vi.spyOn(api, 'cloudSkill').mockResolvedValue(bundled)
    const update = vi.spyOn(api, 'updateOfficialSkill').mockResolvedValue({
      ...bundled, official: { ...bundled.official!, autoUpdate: false },
    })
    render(<CloudSkillWorkbench {...props} selectedId={bundled.id} />)
    const toggle = await screen.findByRole<HTMLInputElement>('switch', { name: '随平台更新' })
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.checked).toBe(false))
    expect(update).toHaveBeenCalledWith(bundled.id, { autoUpdate: false, expectedVersion: bundled.version }, expect.any(AbortSignal))
    expect(screen.getByRole<HTMLInputElement>('switch', { name: '在 ForkSelf 中启用' }).checked).toBe(true)
  })

  it.each([
    { externalSource: false, repo: 'https://example.test/skills', mode: '随平台更新', action: '使用内置版本' },
    { externalSource: true, repo: '', mode: '自动更新', action: '更新到最新' },
  ])('uses explicit source metadata for $mode even when the repository differs', async ({ externalSource, repo, mode, action }) => {
    const { props } = fixture([bundled])
    const skill = { ...bundled, official: { ...bundled.official!, externalSource, repo, updateAvailable: true } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ skill })))
    render(<CloudSkillWorkbench {...props} selectedId={skill.id} />)
    expect(await screen.findByRole('switch', { name: mode })).toBeTruthy()
    expect(screen.getByRole('button', { name: action })).toBeTruthy()
  })

  it('keeps customized files protected and blocks replacing an unsaved edit', async () => {
    const custom = { ...bundled, official: { ...bundled.official!, autoUpdate: false, locallyModified: true } }
    const { props, api } = fixture([custom])
    vi.spyOn(api, 'cloudSkill').mockResolvedValue(custom)
    const apply = vi.spyOn(api, 'updateOfficialSkill')
    render(<CloudSkillWorkbench {...props} selectedId={custom.id} />)
    const toggle = await screen.findByRole('switch', { name: '随平台更新' })
    expect(toggle.hasAttribute('disabled')).toBe(true)
    click('使用内置版本')
    expect(screen.getByRole('dialog', { name: '使用官方版本？' })).toBeTruthy()
    click('取消')
    change('Skill 文件内容', '未保存的修改')
    expect(screen.getByRole('button', { name: '使用内置版本' }).hasAttribute('disabled')).toBe(true)
    expect(apply).not.toHaveBeenCalled()
  })

  it('protects official skills from deletion and excludes disabled official skills from ForkSelf completion', async () => {
    const officialSkill: CloudSkillDetail = {
      ...personal,
      id: 'official-kb',
      name: '知识库整理与维护',
      slug: 'kb-curator',
      description: '知识库维护',
      official: {
        key: 'official-skill:kb-curator',
        repo: 'https://github.com/yttydcs/ai-builder-skills',
        branch: 'main',
        path: 'skills/kb-curator',
        protected: true,
        autoUpdate: true,
        syncToNode: true,
        locallyModified: false,
        updateAvailable: true,
      },
    }
    const { props, api } = fixture([officialSkill])
    vi.spyOn(api, 'cloudSkill').mockResolvedValue(officialSkill)
    const updateOfficial = vi.spyOn(api, 'updateOfficialSkill').mockResolvedValue({
      ...officialSkill,
      official: { ...officialSkill.official!, syncToNode: false },
    })
    const checkOfficial = vi.spyOn(api, 'checkOfficialSkills').mockResolvedValue({
      checkedAt: time,
      updatedIds: [],
      skills: [officialSkill],
    })

    const { rerender } = render(<CloudSkillWorkbench {...props} />)
    expect(screen.getByText('官方内置')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '删除 知识库整理与维护' })).toBeNull()
    click('检查官方更新')
    await waitFor(() => expect(checkOfficial).toHaveBeenCalled())

    rerender(<CloudSkillWorkbench {...props} selectedId={officialSkill.id} />)
    await screen.findByRole('heading', { name: officialSkill.name })
    expect(screen.getByRole('switch', { name: '自动更新' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: '在 ForkSelf 中启用' }))
    await waitFor(() => expect(updateOfficial).toHaveBeenCalledWith(
      officialSkill.id,
      { syncToNode: false, expectedVersion: officialSkill.version },
      expect.any(AbortSignal),
    ))

    expect(buildCloudSkillTokens([officialSkill]).map(t => t.name)).toEqual(['kb-curator'])
    expect(buildCloudSkillTokens([{ ...officialSkill, official: { ...officialSkill.official!, syncToNode: false } }])).toEqual([])
  })
})

describe('cloud skill configuration navigation', () => {
  it('installs a complete personal bundle through a compatible client even with cloud invocation disabled', async () => {
    const bundle: CloudSkillDetail = {
      ...personal, skillBundle: true, hasScripts: true, fileCount: 2, files: shared.files, size: 120000,
      official: { key: 'official-skill:release-audit', repo: '', branch: '', path: '', protected: true, autoUpdate: true, syncToNode: false, locallyModified: false, updateAvailable: false },
    }
    const { api } = fixture([bundle])
    const machine: Machine = { ...acpMachine, resourceSync: true, harnesses: [{ ...acpMachine.harnesses[0], id: 'codex', protocol: 'codex-app-server', name: 'Codex' }] }
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: personal.ownerId, name: 'Owner', email: 'owner@example.test' })
    vi.spyOn(api, 'cloudSkills').mockResolvedValue({ skills: [bundle], limits })
    vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [], limits: libraryLimits })
    vi.spyOn(api, 'cloudSkill').mockResolvedValue(bundle)
    const policy = { resourceId: bundle.id, version: 0, scope: 'all' as const, autoSync: false, machineIds: [], harnesses: [] }
    vi.spyOn(api, 'configurationSyncPolicy').mockResolvedValue({ policy, deployments: [] })
    const savePolicy = vi.spyOn(api, 'saveConfigurationSyncPolicy').mockResolvedValue({ policy: { ...policy, version: 1, autoSync: true }, deployments: [] })
    const target = { id: 'codex-user-skills', label: 'Skills', scopes: ['user' as const], maxBytes: 9 << 20 }
    const job = { machineId: machine.id, harnessId: 'codex', status: 'succeeded' as const, createdAt: time, expiresAt: time }
    const discover = { ...job, id: 'inspect', action: 'targets' as const }
    vi.spyOn(api, 'resourceSyncTargets')
      .mockResolvedValueOnce({ ...discover, result: { action: 'targets', supported: true, targets: [{ ...target, kinds: ['skill'] }] } })
      .mockResolvedValue({ ...discover, result: { action: 'targets', supported: true, targets: [{ ...target, kinds: ['skill', 'skill_bundle'] }] } })
    const preview = vi.spyOn(api, 'resourceSyncPreview').mockResolvedValue({ ...job, id: 'preview', action: 'preview', result: { action: 'preview', supported: true, summary: '写入整个目录', canApply: true } })
    const applied = { ...job, id: 'applied', action: 'apply' as const, result: { action: 'apply' as const, supported: true, backupId: 'backup' } }
    const apply = vi.spyOn(api, 'resourceSyncApply').mockResolvedValue(applied)
    vi.spyOn(api, 'resourceSyncOperation').mockResolvedValue(applied)
    const rollback = vi.spyOn(api, 'resourceSyncRollback').mockResolvedValue({ ...job, id: 'restored', action: 'rollback', result: { action: 'rollback', supported: true, rolledBack: true, appliedHash: 'absent' } })

    render(<ConfigurationWorkspace api={api} active machines={[machine]} sessions={[]} events={{}} enableCloudSkills onDirtyChange={vi.fn()} />)
    expect(await screen.findByRole('button', { name: '检查内置版本' })).toBeTruthy()
    fireEvent.click(await screen.findByRole('treeitem', { name: /发布巡检/ }))
    await screen.findByRole('button', { name: '原生安装' })
    expect(screen.getByRole('switch', { name: '随平台更新' })).toBeTruthy()
    click('原生安装')
    fireEvent.click(await screen.findByRole('switch', { name: /自动同步此 Skill/ }))
    click('保存同步设置')
    await waitFor(() => expect(savePolicy).toHaveBeenCalledWith(bundle.id, { expectedVersion: 0, autoSync: true, scope: 'all', machineIds: [], harnesses: [] }, expect.any(AbortSignal)))
    click('手动同步')
    const select = async (label: string, name: string) => {
      fireEvent.click(await screen.findByRole('button', { name: new RegExp('^' + label) }))
      fireEvent.click(await screen.findByRole('option', { name }))
    }
    await select('同步设备', '本机')
    await select('同步 Harness', 'Codex CLI')
    await screen.findByText(/仅支持单文件 Skill/)
    expect(screen.getByRole('button', { name: '预览变更' }).hasAttribute('disabled')).toBe(true)
    click('刷新位置')
    await waitFor(() => expect(screen.queryByText(/仅支持单文件 Skill/)).toBeNull())
    await select('同步位置', target.label)
    click('预览变更')
    await screen.findByText('写入整个目录')
    expect(preview).toHaveBeenCalledWith({ resourceId: bundle.id, expectedVersion: bundle.version, machineId: machine.id, harnessId: 'codex', targetId: target.id, scope: 'user' }, expect.any(AbortSignal))
    click('刷新位置')
    await waitFor(() => expect(screen.getByRole('button', { name: '预览变更' }).hasAttribute('disabled')).toBe(false))
    expect(screen.getByRole('button', { name: '确认同步' }).hasAttribute('disabled')).toBe(true)
    click('预览变更')
    await screen.findByText('写入整个目录')
    click('确认同步')
    await screen.findByText('已同步到设备。')
    expect(apply).toHaveBeenCalledWith('preview', expect.any(AbortSignal))
    await waitFor(() => expect(screen.getByRole('button', { name: '恢复备份' }).hasAttribute('disabled')).toBe(false))
    click('恢复备份')
    click('确认恢复')
    await screen.findByText('已恢复同步前的版本。')
    expect(rollback).toHaveBeenCalledWith('applied', expect.any(AbortSignal))
  }, 15000)

  it('keeps native installation out of project and storage skills, and protects unsaved edits', async () => {
    const { api, props } = fixture()
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: personal.ownerId, name: 'Owner', email: 'owner@example.test' })
    const storage = { ...personal, id: 'vol-skill', name: '存储 Skill', storageBinding: { volumeId: 'volume', path: 'skill/' } }
    vi.spyOn(api, 'cloudSkill').mockResolvedValueOnce(shared).mockResolvedValueOnce(storage).mockResolvedValueOnce(personal)
    const view = render(<CloudSkillWorkbench {...props} selectedId={shared.id} />)
    await screen.findByRole('heading', { name: shared.name })
    expect(screen.queryByRole('button', { name: '原生安装' })).toBeNull()
    view.rerender(<CloudSkillWorkbench {...props} selectedId={storage.id} />)
    await screen.findByRole('heading', { name: storage.name })
    expect(screen.queryByRole('button', { name: '原生安装' })).toBeNull()
    view.rerender(<CloudSkillWorkbench {...props} selectedId={personal.id} />)
    const install = await screen.findByRole('button', { name: '原生安装' })
    expect(install.hasAttribute('disabled')).toBe(false)
    change('用途简介', '未保存')
    expect(install.hasAttribute('disabled')).toBe(true)
  })

  it('updates the tree and completion list after save and delete, and guards a dirty draft', async () => {
    const { api } = fixture([])
    const publish = vi.fn<(skills: CloudSkillSummary[]) => void>()
    vi.spyOn(api, 'cloudSkills').mockResolvedValue({ skills: [shared], limits })
    vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [], limits: libraryLimits })
    vi.spyOn(api, 'cloudSkill').mockResolvedValue(shared)
    const remove = vi.spyOn(api, 'deleteCloudSkill').mockResolvedValue()
    render(<ConfigurationWorkspace api={api} active machines={[]} sessions={[]} events={{}} enableCloudSkills onDirtyChange={vi.fn()} onCloudSkillsChanged={publish} />)
    const sharedNode = await screen.findByRole('treeitem', { name: /节点巡检/ })
    click('新建 Skill')
    change('Skill 名称', 'Test skill')
    fireEvent.click(sharedNode)
    expect(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).toBeTruthy()
    click('继续编辑')
    change('用途简介', '测试实时同步')
    click('保存 Skill')
    const savedNode = await screen.findByRole('treeitem', { name: 'Test skill' })
    expect(savedNode.getAttribute('aria-selected')).toBe('true')
    expect(publish).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'created' }), expect.objectContaining({ id: shared.id })])
    const published = publish.mock.lastCall?.[0][0]
    expect(published?.files[0]).not.toHaveProperty('content')
    click('删除')
    click('删除 Skill')
    await waitFor(() => expect(screen.queryByRole('treeitem', { name: 'Test skill' })).toBeNull())
    expect(remove).toHaveBeenCalledWith('created', 1, expect.any(AbortSignal))
    expect(publish).toHaveBeenLastCalledWith([shared])
    fireEvent.click(screen.getByRole('treeitem', { name: /节点巡检/ }))
    await screen.findByRole('heading', { name: shared.name })
    expect((screen.getByLabelText('Skill 名称') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('Skill 文件内容') as HTMLTextAreaElement).readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull()
  }, 15000)
})

describe('cloud skill completion', () => {
  const native: Token = { id: 'native', name: personal.slug, insertText: '$release-audit', kind: 'skill', prefix: '$', description: 'Native release audit' }
  const command: Token = { id: 'command', name: 'compact', insertText: '/compact', kind: 'command', prefix: '/', description: 'Compact' }
  it('applies project and cloud precedence while preserving unrelated native commands', () => {
    const projectOverride = { ...shared, slug: personal.slug }
    expect(buildCloudSkillTokens([personal, projectOverride]).map(token => token.id)).toEqual(['cloud_skill:personal-audit'])
    expect(buildCloudSkillTokens([personal, projectOverride], 'another-project').map(token => token.id)).toEqual(['cloud_skill:personal-audit'])
    const merged = mergeComposerTokens([native, command], buildCloudSkillTokens([personal, projectOverride], 'ops'))
    expect(merged.map(token => token.id)).toEqual(['cloud_skill:shared-audit', 'command'])
    expect(merged[0].badge).toBe('项目云端 · 脚本')
    expect(extractReferencedCloudSkillIds('运行 $release-audit。再运行 $release-audit', merged)).toEqual([shared.id])
    expect(extractReferencedCloudSkillIds('运行 $release-auditor', merged)).toEqual([])
    expect(extractReferencedSkillIds('$release-audit', merged, 'codex-app-server')).toEqual([])
  })

  it('offers cloud $ completion in ACP without native catalog tokens and only sends cloudSkillIds', () => {
    const onSubmit = vi.fn()
    function AcpComposer() {
      const [value, setValue] = useState('')
      return <Composer value={value} onChange={setValue} onSubmit={onSubmit} placeholder="输入消息" protocol="acp" canSend tokens={mergeComposerTokens([], buildCloudSkillTokens([personal, shared]))} />
    }
    render(<AcpComposer />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '$', selectionStart: 1 } })
    const option = screen.getByRole('option', { name: /\$release-audit/ })
    expect(within(option).getByText('个人云端')).toBeTruthy()
    expect(screen.queryByRole('option', { name: /\$node-audit/ })).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('$release-audit ')
    click('发送消息')
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: '$release-audit', cloudSkillIds: [personal.id] }))
    expect(onSubmit.mock.lastCall?.[0]).not.toHaveProperty('skillIds')
  })

  it('keeps cloud completion usable while an existing session is offline and forwards the IDs on reconnect', async () => {
    const session: Session = {
      id: 'session', machineId: acpMachine.id, harnessId: 'claude', projectId: 'ops',
      title: '节点运维', cwd: '/workspace', status: 'idle', capabilities, createdAt: time, updatedAt: time,
    }
    const onSendMessage = vi.fn().mockResolvedValue({ queued: false })
    const props = {
      session, events: [], eventError: null, busy: false, onAction: vi.fn(), onSendMessage, onMachine: vi.fn(),
      tokens: buildCloudSkillTokens([personal, shared], session.projectId),
    }
    const view = render(<Conversation {...props} machine={{ ...acpMachine, online: false }} />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '$node', selectionStart: 5 } })
    expect(screen.getByRole('option', { name: /\$node-audit/ })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('$node-audit ')
    expect(input.parentElement?.querySelector('.composer-inline-skill-mark')?.textContent).toBe('$node-audit')
    expect((screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement).disabled).toBe(true)
    expect(onSendMessage).not.toHaveBeenCalled()
    view.rerender(<Conversation {...props} machine={acpMachine} />)
    click('发送消息')
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledExactlyOnceWith({ text: '$node-audit', cloudSkillIds: [shared.id] }))
  })

  it('passes cloud skill IDs to a new ACP conversation before an Inspect catalog exists', async () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const onEnsureCatalog = vi.fn()
    function NewConversation() {
      const [draft, setDraft] = useState('')
      return <NewConversationPage machines={[acpMachine]} sessions={[]} projects={[]} projectDetails={{}} currentUserId="user-1"
        cloudSkills={[personal]} draft={draft} onDraftChange={setDraft} onStart={onStart} inspectCache={{}}
        onEnsureCatalog={onEnsureCatalog} onLoadProject={vi.fn()} onCreateProject={vi.fn()} onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()} onOpenHarnesses={vi.fn()} initialMachineId={acpMachine.id} initialHarnessId="claude" initialCwd="/workspace" />
    }
    render(<NewConversation />)
    const input = screen.getByLabelText('新对话消息')
    fireEvent.change(input, { target: { value: '$', selectionStart: 1 } })
    expect(screen.getByRole('option', { name: /\$release-audit/ })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.parentElement?.querySelector('.composer-inline-skill-mark')?.textContent).toBe('$release-audit')
    click('开始对话')
    await waitFor(() => expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: acpMachine.id, harnessId: 'claude' }),
      { text: '$release-audit', cloudSkillIds: [personal.id] },
    ))
    expect(onEnsureCatalog).not.toHaveBeenCalled()
  })
})
