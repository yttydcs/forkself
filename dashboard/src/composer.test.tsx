import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Composer } from './composer'
import { buildSkillHighlightIndex, deriveSessionTitle, detectComposerTrigger, detectReferenceTrigger, extractActiveReferences, extractReferencedSkillIds, filterReferenceOptions, normalizePastedFilename, segmentReferenceHighlights } from './composer-helpers'
import type { ComposerReferenceOption } from './composer-helpers'
import type { ComposerAttachmentItem, InspectResult, MessageAttachment, Model, Token } from './types'

const codexSkill: Token = {
  id: 'skill-review',
  kind: 'skill',
  prefix: '$',
  name: 'code-review',
  description: '审查代码改动',
  insertText: '$code-review',
}
const caseDrive: Token = {
  id: 'cloud_skill:official-case',
  kind: 'skill',
  prefix: '$',
  name: 'case-drive',
  insertText: '$case-drive',
  source: 'cloud',
}
const piSkill: Token = {
  id: 'pi-skill',
  kind: 'skill',
  prefix: '/',
  name: 'skill:review',
  description: 'Pi 原生技能',
  insertText: '/skill:review',
}
const acpCommand: Token = {
  id: 'acp-cmd',
  kind: 'command',
  prefix: '/',
  name: 'compact',
  description: 'ACP 原生命令',
  insertText: '/compact',
}
const models: Model[] = [
  { id: 'gpt-5-codex', name: 'GPT-5 Codex', isDefault: true },
  { id: 'gpt-5-mini', name: 'GPT-5 Mini' },
]

describe('composer helpers and protocol token boundaries', () => {
  it('derives concise session titles from first non-empty prompt lines', () => {
    expect(deriveSessionTitle('   \n  检查   auth.ts   的边界条件 \n第二行')).toBe('检查 auth.ts 的边界条件')
    expect(deriveSessionTitle('a'.repeat(60)).length).toBeLessThanOrEqual(48)
    expect(deriveSessionTitle('   ')).toBe('新对话')
  })

  it('emits skillIds only for codex-app-server $skill tokens and leaves Pi/ACP native text without skillIds', () => {
    expect(extractReferencedSkillIds('请运行 $code-review 检查变更', [codexSkill], 'codex-app-server')).toEqual(['skill-review'])
    expect(extractReferencedSkillIds('请运行 /skill:review 检查变更', [piSkill], 'pi-rpc')).toEqual([])
    expect(extractReferencedSkillIds('请运行 /compact 压缩上下文', [acpCommand], 'acp')).toEqual([])
    expect(extractReferencedSkillIds('请运行 $code-review', [codexSkill], 'acp')).toEqual([])
  })

  it('recognizes # as reserved platform syntax and only autocompletes advertised Harness prefixes', () => {
    expect(detectComposerTrigger('#future', 7, [codexSkill])?.kind).toBe('reserved-hash')
    expect(detectComposerTrigger('/comp', 5, [codexSkill])).toBeNull()
    expect(detectComposerTrigger('@file', 5, [codexSkill])).toBeNull()
    const match = detectComposerTrigger('run $cod', 8, [codexSkill])
    expect(match?.kind).toBe('autocomplete')
    if (match?.kind === 'autocomplete') expect(match.matches).toEqual([codexSkill])
  })

  it('matches complete catalog skills at Controller boundaries and preserves tracked @ labels', () => {
    const skills = buildSkillHighlightIndex([caseDrive, codexSkill, piSkill, acpCommand])
    const ref = { kind: 'session' as const, id: 's', label: '计划 $case-drive' }
    const text = '$case-drive，(@计划 $case-drive) “$code-review”\n<$case-drive> $case-drive、结束'
    const parts = segmentReferenceHighlights(text, [ref], skills)
    expect(parts.map(part => part.text).join('')).toBe(text)
    expect(parts.filter(part => part.highlighted).map(part => part.skill ?? part.ref)).toEqual([
      caseDrive, ref, codexSkill, caseDrive, caseDrive,
    ])
    const plain = '$case $case-drive-x a$case-drive $case-drive_1 $case-drive中文 $CASE-DRIVE $other $5 /compact /skill:review'
    expect(segmentReferenceHighlights(plain, [], skills)).toEqual([{ text: plain, highlighted: false }])
  })
})

describe('Composer UI interactions', () => {
  it('updates inline skill marks for typing, edits and pasted text without changing the payload', () => {
    const onSubmit = vi.fn()
    function Draft() {
      const [value, setValue] = useState('')
      return <Composer value={value} onChange={setValue} onSubmit={onSubmit} placeholder="输入消息" canSend tokens={[caseDrive]} />
    }
    const { container } = render(<Draft />)
    const input = screen.getByLabelText('会话消息')
    const marks = () => Array.from(container.querySelectorAll('.composer-highlight-backdrop mark'), mark => mark.textContent)
    fireEvent.change(input, { target: { value: '$case-dri' } })
    expect(marks()).toEqual([])
    fireEvent.change(input, { target: { value: '$case-drive' } })
    expect(marks()).toEqual(['$case-drive'])
    fireEvent.change(input, { target: { value: '$case-driver' } })
    expect(container.querySelector('.composer-highlight-backdrop')).toBeNull()

    const pasted = '请运行 $case-drive。\n再次运行 $case-drive 和 $unknown'
    expect(fireEvent.paste(input, { clipboardData: { files: [], getData: () => pasted } })).toBe(true)
    fireEvent.input(input, { target: { value: pasted }, inputType: 'insertFromPaste' })
    expect(marks()).toEqual(['$case-drive', '$case-drive'])
    expect(container.querySelector('.composer-highlight-backdrop')?.textContent).toBe(pasted)
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ text: pasted, cloudSkillIds: ['official-case'] })
  })

  it('recomputes restored draft highlights when the scoped skill catalog changes', () => {
    const props = { value: '执行 $case-drive。', onSubmit: vi.fn(), onChange: vi.fn(), placeholder: '输入消息', canSend: true }
    const view = render(<Composer {...props} />)
    const input = screen.getByLabelText('会话消息')
    Object.defineProperties(input, { offsetWidth: { value: 350 }, clientWidth: { value: 340 } })
    input.scrollTop = 40
    expect(view.container.querySelector('.composer-highlight-backdrop')).toBeNull()
    view.rerender(<Composer {...props} tokens={[caseDrive]} />)
    const backdrop = view.container.querySelector<HTMLElement>('.composer-highlight-backdrop')
    expect(backdrop?.getAttribute('aria-hidden')).toBe('true')
    expect(backdrop?.querySelector('mark')?.textContent).toBe('$case-drive')
    expect(backdrop?.style.right).toBe('10px')
    expect(backdrop?.scrollTop).toBe(40)
    fireEvent.scroll(input, { target: { scrollTop: 80 } })
    expect(backdrop?.scrollTop).toBe(80)
    view.rerender(<Composer {...props} tokens={[codexSkill]} />)
    expect(view.container.querySelector('.composer-highlight-backdrop')).toBeNull()
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('renders quiet arrow-up send and square stop controls without bright blue pills', () => {
    const onInterrupt = vi.fn()
    const view = render(
      <Composer
        value="准备发送"
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend
      />,
    )
    const send = screen.getByRole('button', { name: '发送消息' })
    expect(send.className).toContain('composer-send-button')
    expect(screen.queryByRole('button', { name: '停止回合' })).toBeNull()

    view.rerender(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="运行中"
        canSend={false}
        active
        canInterrupt
        onInterrupt={onInterrupt}
      />,
    )
    const stop = screen.getByRole('button', { name: '停止回合' })
    expect(stop.textContent).toBe('')
    fireEvent.mouseEnter(stop.parentElement!)
    expect(screen.getByRole('tooltip').textContent).toBe('停止当前回合')
    fireEvent.click(stop)
    expect(onInterrupt).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: '发送消息' })).toBeNull()
  })

  it('autocompletes Codex $skill, restores cursor, sends skillIds, and sends # as normal text without a preachy hint', () => {
    const onSubmit = vi.fn()
    function HarnessComposer() {
      const [value, setValue] = useState('')
      return (
        <Composer
          value={value}
          onChange={setValue}
          onSubmit={onSubmit}
          placeholder="输入消息"
          canSend
          protocol="codex-app-server"
          tokens={[codexSkill]}
          models={models}
          modelSelection
          selectedModelId="gpt-5-mini"
          onModelChange={vi.fn()}
        />
      )
    }

    render(<HarnessComposer />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '$cod', selectionStart: 4 } })
    const option = screen.getByRole('option', { name: /\$code-review/ })
    expect(option).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('$code-review ')
    expect(input.parentElement?.querySelector('mark')?.textContent).toBe('$code-review')
    expect(screen.queryByRole('listbox', { name: 'Harness 快捷项' })).toBeNull()

    fireEvent.change(input, { target: { value: '$code-review 检查代码 #', selectionStart: 19 } })
    expect(screen.queryByText(/保留语法/)).toBeNull()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith({
      text: '$code-review 检查代码 #',
      modelId: 'gpt-5-mini',
      skillIds: ['skill-review'],
    })
  })

  it('does not re-emit onConfigurationChange across rerenders with unchanged native configuration', () => {
    const onConfigChange = vi.fn()
    const view = render(
      <Composer
        value="草稿"
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend
        contextKey="ctx-1"
        onConfigurationChange={onConfigChange}
      />,
    )
    expect(onConfigChange).toHaveBeenCalledTimes(1)
    view.rerender(
      <Composer
        value="草稿更新"
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend
        contextKey="ctx-2"
        onConfigurationChange={onConfigChange}
      />,
    )
    expect(onConfigChange).toHaveBeenCalledTimes(1)
  })

  it('closes autocomplete on Escape without submitting or losing focus and never leaks skillIds for ACP /commands', () => {
    const onSubmit = vi.fn()
    function AcpComposer() {
      const [value, setValue] = useState('')
      return (
        <Composer
          value={value}
          onChange={setValue}
          onSubmit={onSubmit}
          placeholder="输入消息"
          canSend
          protocol="acp"
          tokens={[acpCommand]}
        />
      )
    }

    render(<AcpComposer />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    input.focus()
    fireEvent.change(input, { target: { value: '/com', selectionStart: 4 } })
    expect(screen.getByRole('option', { name: /\/compact/ })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(input)

    fireEvent.change(input, { target: { value: '/compact', selectionStart: 8 } })
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith({ text: '/compact' })
  })

  it('caps autocomplete popover width to the composer width and at most 480px on wide viewports', () => {
    const longCommand: Token = {
      id: 'long-cmd',
      kind: 'command',
      prefix: '/',
      name: 'subagents-inspect-rpc',
      description: 'Host integration bridge: answer an async child inspection request with a correlated widget payload (no model turn) and a very long description',
      insertText: '/subagents-inspect-rpc',
    }
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName === 'FORM') {
        return { left: 600, top: 760, right: 1200, bottom: 840, width: 600, height: 80, x: 600, y: 760, toJSON() {} }
      }
      return origRect.call(this)
    })
    try {
      function WideComposer() {
        const [value, setValue] = useState('')
        return (
          <Composer
            value={value}
            onChange={setValue}
            onSubmit={vi.fn()}
            placeholder="输入消息"
            canSend
            protocol="acp"
            tokens={[longCommand]}
          />
        )
      }
      render(<WideComposer />)
      const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
      fireEvent.change(input, { target: { value: '/', selectionStart: 1 } })
      const listbox = screen.getByRole('listbox', { name: 'Harness 快捷项' })
      expect(listbox.style.maxWidth).toBe('480px')
      const option = screen.getByRole('option', { name: /\/subagents-inspect-rpc/ })
      expect(option.getAttribute('title')).toBeNull()
      expect(option.getAttribute('data-tooltip')).toContain('Host integration bridge')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('closes autocomplete on compositionStart and never preventsDefault on Arrow/Escape/Enter during IME composition', () => {
    const onSubmit = vi.fn()
    function ImeComposer() {
      const [value, setValue] = useState('')
      return (
        <Composer
          value={value}
          onChange={setValue}
          onSubmit={onSubmit}
          placeholder="输入消息"
          canSend
          protocol="codex-app-server"
          tokens={[codexSkill]}
        />
      )
    }

    render(<ImeComposer />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '$cod', selectionStart: 4 } })
    expect(screen.getByRole('listbox', { name: 'Harness 快捷项' })).toBeTruthy()

    fireEvent.compositionStart(input)
    expect(screen.queryByRole('listbox', { name: 'Harness 快捷项' })).toBeNull()

    for (const key of ['ArrowDown', 'ArrowUp', 'Escape', 'Enter']) {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      fireEvent(input, ev)
      expect(ev.defaultPrevented).toBe(false)
    }

    fireEvent.compositionEnd(input)
    const legacy229 = new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 229, bubbles: true, cancelable: true })
    fireEvent(input, legacy229)
    expect(legacy229.defaultPrevented).toBe(false)

    const nativeComposing = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })
    fireEvent(input, nativeComposing)
    expect(nativeComposing.defaultPrevented).toBe(false)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('exposes compact tiers, icons, tooltips, and popover headers while keeping draft/model/native choices intact across resizes', () => {
    let resizeCallback: ResizeObserverCallback | undefined
    const origResizeObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) { resizeCallback = cb }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    try {
      const onSubmit = vi.fn()
      const onModelChange = vi.fn()
      const onConfigChange = vi.fn()
      let currentWidth = 760
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
        left: 0, top: 0, right: currentWidth, bottom: 120, width: currentWidth, height: 120, x: 0, y: 0, toJSON() {},
      }))

      const catalog = {
        kind: 'catalog' as const,
        capabilities: { models: true, modelSelection: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false },
        catalog: { state: 'ready' as const, modelId: 'gpt-5-mini' },
        configOptions: [
          { id: 'thought_level', name: '原生思考', category: 'thought_level', type: 'select' as const, currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
          { id: 'mode', name: '模式', category: 'mode', type: 'select' as const, currentValue: 'code', options: [{ value: 'code', name: 'Code' }, { value: 'plan', name: 'Plan' }] },
        ],
        models,
      }

      function ResizableComposer() {
        const [draft, setDraft] = useState('保留的草稿内容')
        return (
          <Composer
            value={draft}
            onChange={setDraft}
            onSubmit={onSubmit}
            placeholder="输入消息"
            canSend
            models={models}
            modelSelection
            selectedModelId="gpt-5-mini"
            onModelChange={onModelChange}
            catalog={catalog}
            sessionConfig
            contextKey="m1::codex::/repo::"
            onConfigurationChange={onConfigChange}
          />
        )
      }

      const view = render(<ResizableComposer />)
      const unifiedTrigger = screen.getByRole('button', { name: '模型 GPT-5 Mini · Medium' })
      expect(unifiedTrigger.getAttribute('title')).toBeNull()
      expect(unifiedTrigger.getAttribute('data-tooltip')).toBe('模型：GPT-5 Mini · 原生思考：Medium · 模式：Code')
      fireEvent.mouseEnter(unifiedTrigger)
      expect(screen.getByRole('tooltip').textContent).toBe('模型：GPT-5 Mini · 原生思考：Medium · 模式：Code')
      fireEvent.mouseLeave(unifiedTrigger)
      expect(unifiedTrigger.closest('[data-compact-tier]')?.getAttribute('data-compact-tier')).toBe('model')
      expect(unifiedTrigger.querySelector('.choice-picker-trigger-icon svg')).toBeTruthy()
      // Native options are merged inside the unified popover rather than separate footer pickers
      expect(screen.queryByRole('button', { name: '原生思考 Medium' })).toBeNull()
      expect(screen.queryByRole('button', { name: '模式 Code' })).toBeNull()

      fireEvent.click(unifiedTrigger)
      const popover = screen.getByRole('dialog', { name: '选择模型' })
      const thinkingGroup = within(popover).getByRole('group', { name: '原生思考' })
      fireEvent.change(within(thinkingGroup).getByRole('slider', { name: '原生思考' }), { target: { value: '1' } })
      const modeGroup = within(popover).getByRole('group', { name: '模式' })
      fireEvent.click(within(modeGroup).getByRole('button', { name: 'Plan' }))
      fireEvent.keyDown(popover, { key: 'Escape' })
      expect(screen.getByRole('button', { name: '模型 GPT-5 Mini · High · Plan' }).getAttribute('data-tooltip')).toBe('模型：GPT-5 Mini · 原生思考：High · 模式：Plan')

      const callsBeforeResize = onConfigChange.mock.calls.length
      for (const nextWidth of [560, 420, 320, 375, 760]) {
        currentWidth = nextWidth
        resizeCallback?.([], {} as ResizeObserver)
      }

      expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).value).toBe('保留的草稿内容')
      expect(screen.getByRole('button', { name: '模型 GPT-5 Mini · High · Plan' })).toBeTruthy()
      expect(onModelChange).not.toHaveBeenCalled()
      expect(onSubmit).not.toHaveBeenCalled()
      expect(onConfigChange.mock.calls.length).toBe(callsBeforeResize)
      expect(view.container.querySelector('select')).toBeNull()
    } finally {
      globalThis.ResizeObserver = origResizeObserver
      vi.restoreAllMocks()
    }
  })

  it('triggers unified @ resource picker with filter pills, caps at 8, attaches deduplicated references, and supports @src/ path queries', () => {
    expect(detectReferenceTrigger('查看 @src/app.tsx', 15)).toEqual({ kind: 'reference', query: 'src/app.tsx', start: 3, end: 15 })
    expect(detectReferenceTrigger('查看 @src\\app.tsx', 15)).toEqual({ kind: 'reference', query: 'src\\app.tsx', start: 3, end: 15 })
    expect(detectReferenceTrigger('查看 @记忆', 6)).toEqual({ kind: 'reference', query: '记忆', start: 3, end: 6 })
    expect(extractActiveReferences('参考 @规范 和 @规范', [
      { kind: 'memory', id: 'mem-1', label: '规范' },
      { kind: 'session', id: 'sess-deleted', label: '已删除会话' },
    ])).toEqual([{ kind: 'memory', id: 'mem-1' }])

    const onSubmit = vi.fn()
    const onLoadReferences = vi.fn()
    const referenceOptions: ComposerReferenceOption[] = [
      { kind: 'session', id: 'sess-1', label: '后端联调对话', sublabel: '开发机', harnessId: 'codex' },
      { kind: 'memory', id: 'mem-1', label: '发布约定', sublabel: '前端隔离构建' },
      { kind: 'device', id: 'dev-1', label: 'staging-k8s', sublabel: 'k8s://staging', deviceType: 'kubernetes' },
      { kind: 'machine', id: 'mach-1', label: 'Windows 主力机', sublabel: '在线', os: 'windows' },
      { kind: 'file', id: 'src/app.tsx', label: 'src/app.tsx', sublabel: 'file', badge: '文件' },
      ...Array.from({ length: 8 }, (_, idx) => ({
        kind: 'memory' as const,
        id: `mem-extra-${idx}`,
        label: `扩展记忆-${idx}`,
        sublabel: '说明',
      })),
    ]

    function RefComposer() {
      const [value, setValue] = useState('')
      return (
        <Composer
          value={value}
          onChange={setValue}
          onSubmit={onSubmit}
          placeholder="输入消息"
          canSend
          referenceOptions={referenceOptions}
          onLoadReferences={onLoadReferences}
        />
      )
    }

    render(<RefComposer />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement

    // Path-like @src/app.tsx keeps the @ picker open and matches workspace files
    fireEvent.change(input, { target: { value: '请检查 @src/app', selectionStart: 12 } })
    expect(onLoadReferences).toHaveBeenCalledOnce()
    expect(screen.getByRole('option', { name: /src\/app\.tsx/ })).toBeTruthy()

    // Typing @ opens picker and caps rendered options at 8
    fireEvent.change(input, { target: { value: '参考 @', selectionStart: 4 } })
    const listbox = screen.getByRole('listbox', { name: '引用平台资源' })
    expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(8)

    // Filter pill narrows to 设备 (includes device + machine)
    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    expect(screen.getByRole('option', { name: /staging-k8s/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /Windows 主力机/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /发布约定/ })).toBeNull()

    // Selecting inserts inline @名称 and preserves sentence order
    fireEvent.click(screen.getByRole('option', { name: /staging-k8s/ }))
    expect(input.value).toBe('参考 @staging-k8s ')

    // Add a second reference and a dismissed @file token via Esc
    fireEvent.change(input, { target: { value: '参考 @staging-k8s 并看 @发布', selectionStart: 23 } })
    fireEvent.click(screen.getByRole('option', { name: /发布约定/ }))
    expect(input.value).toBe('参考 @staging-k8s 并看 @发布约定 ')

    fireEvent.change(input, { target: { value: '参考 @staging-k8s 并看 @发布约定 和 @readme', selectionStart: 35 } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox', { name: '引用平台资源' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(onSubmit).toHaveBeenCalledWith({
      text: '参考 @staging-k8s 并看 @发布约定 和 @readme',
      references: [
        { kind: 'device', id: 'dev-1' },
        { kind: 'memory', id: 'mem-1' },
      ],
    })
  })

  it('shows a single action button: Stop when active and empty, Send/Queue when non-empty, disabled Send when idle and empty', () => {
    const onSubmit = vi.fn()
    const onInterrupt = vi.fn()
    const view = render(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        placeholder="运行中"
        canSend={false}
        canQueue
        active
        canInterrupt
        onInterrupt={onInterrupt}
      />,
    )
    expect(screen.getByRole('button', { name: '停止回合' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '加入排队' })).toBeNull()

    view.rerender(
      <Composer
        value="结束后顺便跑单测"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        placeholder="运行中"
        canSend={false}
        canQueue
        active
        canInterrupt
        onInterrupt={onInterrupt}
      />,
    )
    expect(screen.queryByRole('button', { name: '停止回合' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '加入排队' }))
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ text: '结束后顺便跑单测', queueIfBusy: true })

    view.rerender(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        placeholder="空闲"
        canSend
        canQueue={false}
        active={false}
        canInterrupt={false}
        onInterrupt={onInterrupt}
      />,
    )
    expect(screen.queryByRole('button', { name: '停止回合' })).toBeNull()
    expect((screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('highlights active @ references inline, supports chip removal, and injects dropped workspace @ references', () => {
    const onSubmit = vi.fn()
    function DropComposer() {
      const [value, setValue] = useState('请结合')
      const [injected, setInjected] = useState<{ nonce: number; option: { kind: 'session'; id: string; label: string; sublabel: string; harnessId: string } } | null>(null)
      return (
        <div>
          <button
            type="button"
            onClick={() => setInjected({ nonce: 1, option: { kind: 'session', id: 'sess-9', label: '后端接口实现', sublabel: 'codex', harnessId: 'codex' } })}
          >
            模拟拖入会话
          </button>
          <Composer
            value={value}
            onChange={setValue}
            onSubmit={onSubmit}
            placeholder="输入消息"
            canSend
            injectedReference={injected}
          />
        </div>
      )
    }

    const { container } = render(<DropComposer />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.select(input, { target: { selectionStart: 3 } })

    fireEvent.click(screen.getByRole('button', { name: '模拟拖入会话' }))

    expect(input.value).toBe('请结合 @后端接口实现 ')
    expect(container.querySelector('.composer-active-refs')).toBeNull()
    expect(container.querySelector('mark.composer-inline-ref-mark')?.textContent).toBe('@后端接口实现')

    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(onSubmit).toHaveBeenCalledWith({
      text: '请结合 @后端接口实现',
      references: [{ kind: 'session', id: 'sess-9' }],
    })

    fireEvent.change(input, { target: { value: '请结合 ' } })
    expect(container.querySelector('mark.composer-inline-ref-mark')).toBeNull()
  })

  it('renders autoApprove switch chip only when canSkipPermissions is true, stays enabled while active, and auto-fetches unloaded model settings once', () => {
    const onAutoApproveChange = vi.fn()
    const onEnsureModelSettings = vi.fn()
    const catalog: InspectResult = {
      kind: 'catalog',
      harnessKey: 'acp:antigravity',
      capabilities: { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true },
      catalog: { state: 'ready', modelId: 'model-a' },
      models: [
        { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] },
        { id: 'model-b', name: 'Model B' },
      ],
    }

    const view = render(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend={false}
        active
        canInterrupt
        onInterrupt={vi.fn()}
        sessionConfig
        contextKey="m-1::antigravity::/srv::"
        catalog={catalog}
        models={catalog.models}
        modelSelection
        selectedModelId="model-b"
        onModelChange={vi.fn()}
        onEnsureModelSettings={onEnsureModelSettings}
        canSkipPermissions
        autoApprove={false}
        onAutoApproveChange={onAutoApproveChange}
      />,
    )

    // Auto-fetches model-b native settings exactly once without requiring navigation to Devices
    expect(onEnsureModelSettings).toHaveBeenCalledExactlyOnceWith('model-b')

    // In-place retry button forces refresh
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    expect(onEnsureModelSettings).toHaveBeenLastCalledWith('model-b', true)

    // Auto-approve switch lives inside ModelPicker when models/options exist, and stays accessible while active
    expect(screen.queryByRole('switch', { name: '跳过审批' })).toBeNull()
    const modelTrigger = screen.getByRole('button', { name: '模型 Model B' }) as HTMLButtonElement
    expect(modelTrigger.disabled).toBe(false)
    fireEvent.click(modelTrigger)
    const dialog = screen.getByRole('dialog', { name: '选择模型' })
    expect((within(dialog).getByRole('button', { name: '选择模型 Model A' }) as HTMLButtonElement).disabled).toBe(true)
    const toggle = within(dialog).getByRole('switch', { name: '跳过审批' }) as HTMLButtonElement
    expect(toggle.disabled).toBe(false)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('title')).toBeNull()
    fireEvent.click(toggle)
    expect(onAutoApproveChange).toHaveBeenCalledExactlyOnceWith(true)

    // Shows enabled auto-approve indicator on the trigger button
    view.rerender(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend={false}
        active
        canInterrupt
        onInterrupt={vi.fn()}
        sessionConfig
        contextKey="m-1::antigravity::/srv::"
        catalog={catalog}
        models={catalog.models}
        modelSelection
        selectedModelId="model-b"
        onModelChange={vi.fn()}
        onEnsureModelSettings={onEnsureModelSettings}
        canSkipPermissions
        autoApprove
        onAutoApproveChange={onAutoApproveChange}
      />,
    )
    expect(screen.getByRole('button', { name: '模型 Model B · 已开启跳过审批' })).toBeTruthy()

    // Falls back to standalone switch chip when no models or native options are loaded
    view.rerender(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend
        canSkipPermissions
        autoApprove={false}
        onAutoApproveChange={onAutoApproveChange}
      />,
    )
    const fallbackToggle = screen.getByRole('switch', { name: '跳过审批' }) as HTMLButtonElement
    expect(fallbackToggle.disabled).toBe(false)
    fireEvent.click(fallbackToggle)
    expect(onAutoApproveChange).toHaveBeenCalledTimes(2)

    // Hidden when harness does not support permissions
    view.rerender(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend
        canSkipPermissions={false}
        autoApprove={false}
        onAutoApproveChange={onAutoApproveChange}
      />,
    )
    expect(screen.queryByRole('switch', { name: '跳过审批' })).toBeNull()
  })

  it('scores workspace file & directory references with path-separator equivalence and ordered fuzzy subsequence matching', () => {
    const fileOptions: ComposerReferenceOption[] = [
      { kind: 'file', id: 'src/deep/sub/my-composer-util.ts', label: 'src/deep/sub/my-composer-util.ts', sublabel: 'file', badge: '文件' },
      { kind: 'file', id: 'src/composer.tsx', label: 'src/composer.tsx', sublabel: 'file', badge: '文件' },
      { kind: 'file', id: 'composer.tsx', label: 'composer.tsx', sublabel: 'file', badge: '文件' },
      { kind: 'file', id: 'src/composer-helpers.ts', label: 'src/composer-helpers.ts', sublabel: 'file', badge: '文件' },
      { kind: 'file', id: 'internal/platform', label: 'internal/platform', sublabel: 'dir', badge: '目录' },
      { kind: 'memory', id: 'mem-comp', label: 'composer 规范', sublabel: '说明' },
    ]

    // Exact basename > basename prefix > basename contains
    const byBasename = filterReferenceOptions(fileOptions, 'composer.tsx', 'file', 10)
    expect(byBasename[0]?.id).toBe('composer.tsx')
    expect(byBasename[1]?.id).toBe('src/composer.tsx')

    // Ordered fuzzy subsequence match (@s/comp -> src/composer.tsx) and backslash equivalence
    const fuzzyForward = filterReferenceOptions(fileOptions, 's/comp', 'file', 10)
    expect(fuzzyForward.map((item) => item.id)).toContain('src/composer.tsx')
    const fuzzyBackslash = filterReferenceOptions(fileOptions, 'internal\\plat', 'file', 10)
    expect(fuzzyBackslash[0]?.id).toBe('internal/platform')

    // Composer UI file filter tab, onSearchWorkspaceFiles, and dir sublabel preservation
    const onSubmit = vi.fn()
    const onSearchWorkspaceFiles = vi.fn()
    function FileRefComposer() {
      const [value, setValue] = useState('')
      return (
        <Composer
          value={value}
          onChange={setValue}
          onSubmit={onSubmit}
          placeholder="输入消息"
          canSend
          referenceOptions={fileOptions}
          onSearchWorkspaceFiles={onSearchWorkspaceFiles}
        />
      )
    }
    render(<FileRefComposer />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '请看 @s/comp', selectionStart: 10 } })
    expect(onSearchWorkspaceFiles).toHaveBeenCalledWith('s/comp')
    fireEvent.click(screen.getByRole('button', { name: '文件' }))
    expect(screen.queryByRole('option', { name: /composer 规范/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /src\/composer\.tsx/ }))
    expect(input.value).toBe('请看 @src/composer.tsx ')

    fireEvent.change(input, { target: { value: '请看 @src/composer.tsx 和 @internal/plat', selectionStart: 37 } })
    fireEvent.click(screen.getByRole('option', { name: /internal\/platform/ }))
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(onSubmit).toHaveBeenCalledWith({
      text: '请看 @src/composer.tsx 和 @internal/platform',
      references: [
        { kind: 'file', id: 'src/composer.tsx' },
        { kind: 'file', id: 'internal/platform', sublabel: 'dir' },
      ],
    })
  })

  it('supports Ctrl+V screenshot paste with auto-naming, pure-attachment submit, error retry/remove, drag-drop, and zero raw title attributes', async () => {
    const fixedDate = new Date(2026, 11, 2, 19, 30, 5)
    expect(normalizePastedFilename({ name: 'image.png', type: 'image/png' }, fixedDate)).toBe('粘贴图片-20261202-193005.png')
    expect(normalizePastedFilename({ name: '', type: 'image/png' }, fixedDate)).toBe('粘贴图片-20261202-193005.png')
    expect(normalizePastedFilename({ name: 'report.pdf', type: 'application/pdf' }, fixedDate)).toBe('report.pdf')

    let resolveFirst!: (att: MessageAttachment) => void
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-preview-1')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const onUploadAsset = vi.fn()
      .mockImplementationOnce(() => new Promise<MessageAttachment>((resolve) => { resolveFirst = resolve }))
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({ assetId: 'asset_retry', name: 'spec.txt', mediaType: 'text/plain', size: 12, previewable: false })
    const onSubmit = vi.fn().mockResolvedValue(true)

    try {
      function MultimodalComposer() {
        const [value, setValue] = useState('')
        return (
          <Composer
            value={value}
            onChange={setValue}
            onSubmit={onSubmit}
            placeholder="输入消息"
            canSend
            onUploadAsset={onUploadAsset}
          />
        )
      }

      const { container } = render(<MultimodalComposer />)
      const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
      const attachBtn = screen.getByRole('button', { name: '上传图片或文件' })
      expect(attachBtn.getAttribute('title')).toBeNull()

      // Paste unnamed screenshot (image.png) via Ctrl+V
      const screenshot = new File(['png-bytes'], 'image.png', { type: 'image/png' })
      fireEvent.paste(input, {
        clipboardData: {
          items: [{ kind: 'file', getAsFile: () => screenshot }],
          files: [screenshot],
        },
      })

      expect(onUploadAsset).toHaveBeenCalledTimes(1)
      const uploadedFile = onUploadAsset.mock.calls[0][0] as File
      expect(uploadedFile.name).toMatch(/^粘贴图片-\d{8}-\d{6}\.png$/)
      expect(createObjectURL).toHaveBeenCalledOnce()

      // While uploading, send button stays disabled
      const sendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement
      expect(sendBtn.disabled).toBe(true)
      expect(screen.getByText('上传中…')).toBeTruthy()
      expect(container.querySelector('[title]')).toBeNull()

      // Resolve upload -> pure-attachment send (empty text) becomes enabled!
      resolveFirst({
        assetId: 'asset_img_1',
        name: uploadedFile.name,
        mediaType: 'image/png',
        size: 9,
        previewable: true,
      })
      await waitFor(() => expect(sendBtn.disabled).toBe(false))

      fireEvent.click(sendBtn)
      await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({
        text: '',
        attachments: [{
          assetId: 'asset_img_1',
          name: uploadedFile.name,
          mediaType: 'image/png',
          size: 9,
          previewable: true,
        }],
      }))
      await waitFor(() => expect(screen.queryByLabelText('待发送附件')).toBeNull())
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-preview-1')

      // Drag-and-drop external file highlights form and handles failed upload + retry
      const form = container.querySelector('form.composer') as HTMLFormElement
      const droppedFile = new File(['hello world!'], 'spec.txt', { type: 'text/plain' })
      fireEvent.dragOver(form, {
        dataTransfer: { types: ['Files'], files: [droppedFile], dropEffect: 'none' },
      })
      expect(form.className).toContain('is-file-drag-over')

      fireEvent.drop(form, {
        dataTransfer: { types: ['Files'], files: [droppedFile] },
      })
      expect(form.className).not.toContain('is-file-drag-over')
      await screen.findByText('网络中断')
      expect(sendBtn.disabled).toBe(true)

      const retryBtn = screen.getByRole('button', { name: '重试上传 spec.txt' })
      expect(retryBtn.getAttribute('title')).toBeNull()
      fireEvent.click(retryBtn)
      await waitFor(() => expect(sendBtn.disabled).toBe(false))
      expect(container.querySelector('[title]')).toBeNull()
    } finally {
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    }
  })

  it('accepts a 12.48 MiB RAR and prevents batches over 64 MiB before upload', async () => {
    const onUploadAsset = vi.fn(async (file: File) => ({ assetId: file.name, size: file.size }))
    const onSubmit = vi.fn()
    const { container } = render(<Composer value="" onChange={vi.fn()} onSubmit={onSubmit} placeholder="消息" canSend onUploadAsset={onUploadAsset} />)
    const input = container.querySelector('input[type=file]')!
    const archive = new File(['rar'], 'archive.rar', { type: 'application/vnd.rar' })
    Object.defineProperty(archive, 'size', { value: Math.round(12.48 * 1024 * 1024) })
    fireEvent.change(input, { target: { files: [archive] } })
    expect(onUploadAsset).toHaveBeenCalledWith(archive)
    await screen.findByText('12.5 MB')
    const rest = new File(['zip'], 'rest.zip')
    Object.defineProperty(rest, 'size', { value: 64 * 1024 * 1024 - archive.size })
    fireEvent.change(input, { target: { files: [rest, new File(['x'], 'extra.txt')] } })
    expect(onUploadAsset).toHaveBeenCalledTimes(2)
    expect(onUploadAsset).toHaveBeenLastCalledWith(rest)
    expect(screen.getByRole('alert').textContent).toContain('64 MiB')
    await waitFor(() => expect(screen.queryByText('上传中…')).toBeNull())
    const send = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('移除附件 extra.txt'))
    fireEvent.click(send)
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [expect.objectContaining({ assetId: 'archive.rar' }), expect.objectContaining({ assetId: 'rest.zip' })],
    }))
  })

  it('waits for upload slots and skips waiting files removed from the draft', async () => {
    let fail!: (error: Error) => void
    const onUploadAsset = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ assetId: 'last' })
    render(<Composer value="" onChange={vi.fn()} onSubmit={vi.fn()} placeholder="消息" canSend onUploadAsset={onUploadAsset} />)
    const files = ['one', 'two', 'three', 'four'].map(name => new File(['x'], name))
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { files } })
    expect(onUploadAsset).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByLabelText('移除附件 three'))
    fail(new Error('上传失败'))
    await waitFor(() => expect(onUploadAsset).toHaveBeenCalledTimes(3))
    expect(onUploadAsset).toHaveBeenLastCalledWith(files[3])
  })

  it('waits for explicit re-upload if the project changes while a file is uploading', async () => {
    const file = new File(['idea'], 'draft.txt', { type: 'text/plain' })
    let finish!: (attachment: MessageAttachment) => void
    const onUploadAsset = vi.fn()
      .mockImplementationOnce(() => new Promise<MessageAttachment>(resolve => { finish = resolve }))
      .mockResolvedValue({ assetId: 'asset-b' })
    const onSubmit = vi.fn()
    const composer = (projectId: string) => (
      <Composer value="看下草稿" onChange={vi.fn()} onSubmit={onSubmit} placeholder="输入消息" canSend
        onUploadAsset={onUploadAsset} attachmentProjectId={projectId} />
    )
    const view = render(composer('project-a'))
    const input = screen.getByRole('textbox')
    const send = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement
    fireEvent.paste(input, { clipboardData: { files: [file] } })
    expect(onUploadAsset).toHaveBeenCalledWith(file, 'project-a')
    view.rerender(composer('project-b'))
    finish({ assetId: 'asset-a' })
    await screen.findByText('附件归属不符，请重新上传')
    expect(send.disabled).toBe(true)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).not.toHaveBeenCalled()
    view.rerender(composer('project-a'))
    expect(send.disabled).toBe(false)
    view.rerender(composer('project-b'))
    expect(onUploadAsset).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '重新上传到当前项目 draft.txt' }))
    expect(onUploadAsset).toHaveBeenLastCalledWith(file, 'project-b')
    await waitFor(() => expect(send.disabled).toBe(false))
    fireEvent.click(send)
    expect(onSubmit).toHaveBeenCalledWith({
      text: '看下草稿',
      attachments: [{ assetId: 'asset-b', name: 'draft.txt', mediaType: 'text/plain', size: 4, previewable: false }],
    })
  })

  it('does not silently move restored personal attachments into a project', async () => {
    const file = new File(['draft'], 'personal.txt', { type: 'text/plain' })
    const onUploadAsset = vi.fn().mockResolvedValue({ assetId: 'asset-project' })
    function RestoredComposer() {
      const [items, setItems] = useState<ComposerAttachmentItem[]>([
        { localId: 'pending', name: file.name, mediaType: file.type, size: file.size, status: 'uploading', file },
        { localId: 'saved', name: 'old.txt', mediaType: file.type, size: 8, status: 'ready', assetId: 'asset-personal' },
      ])
      return (
        <Composer value="" onChange={vi.fn()} onSubmit={vi.fn()} placeholder="输入消息" canSend
          onUploadAsset={onUploadAsset} attachmentProjectId="project-a" attachments={items} onAttachmentsChange={setItems} />
      )
    }
    render(<RestoredComposer />)
    const retry = await screen.findByRole('button', { name: '重新上传到当前项目 personal.txt' })
    const send = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement
    expect(onUploadAsset).not.toHaveBeenCalled()
    expect(screen.getByText('请移除后重新添加')).toBeTruthy()
    fireEvent.click(retry)
    expect(onUploadAsset).toHaveBeenCalledWith(file, 'project-a')
    await waitFor(() => expect(screen.queryByText('上传中…')).toBeNull())
    expect(send.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '移除附件 old.txt' }))
    expect(send.disabled).toBe(false)
  })

  it('recovers orphaned uploading attachments after remount by resuming with file or surfacing error when file is absent', async () => {
    const file = new File(['png-data'], 'resumed.png', { type: 'image/png' })
    const onUploadAsset = vi.fn().mockResolvedValue({
      assetId: 'asset_resumed',
      name: 'resumed.png',
      mediaType: 'image/png',
      size: 8,
      previewable: true,
    })

    function RestoredComposer() {
      const [attachments, setAttachments] = useState<ComposerAttachmentItem[]>([
        {
          localId: 'att-resumable',
          name: 'resumed.png',
          mediaType: 'image/png',
          size: 8,
          previewUrl: 'blob:resumed',
          status: 'uploading',
          file,
        },
        {
          localId: 'att-orphaned',
          name: 'lost.png',
          mediaType: 'image/png',
          size: 16,
          status: 'uploading',
        },
      ])
      return (
        <Composer
          value=""
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          placeholder="输入消息"
          canSend
          onUploadAsset={onUploadAsset}
          attachments={attachments}
          onAttachmentsChange={setAttachments}
        />
      )
    }

    render(<RestoredComposer />)

    // Resumable item with File auto-restarts upload once and becomes ready
    await waitFor(() => expect(onUploadAsset).toHaveBeenCalledTimes(1))
    expect(onUploadAsset).toHaveBeenCalledWith(file)

    // Unresumable item without File becomes an error instead of permanently locking Send
    await screen.findByText('上传已中断，请移除后重新添加')
    const sendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(true)

    // Removing the broken item unlocks Send with the resumed attachment ready
    fireEvent.click(screen.getByRole('button', { name: '移除附件 lost.png' }))
    await waitFor(() => expect(sendBtn.disabled).toBe(false))
  })

  it('renders context usage ring with color thresholds, compact no-window tokens, detail breakdown popover, and quick handoff', () => {
    const onContextHandoff = vi.fn()
    const base = {
      value: '',
      onChange: vi.fn(),
      onSubmit: vi.fn(),
      placeholder: '输入消息',
      canSend: true,
      onContextHandoff,
    }
    const view = render(<Composer {...base} />)
    expect(screen.queryByRole('button', { name: /^上下文占用/ })).toBeNull()

    // Zero tokens stays hidden without reserving space
    view.rerender(<Composer {...base} contextUsage={{ usedTokens: 0, contextWindow: 1_000_000 }} />)
    expect(screen.queryByRole('button', { name: /^上下文占用/ })).toBeNull()

    // <70% renders neutral tone and opens breakdown popover with quick handoff
    view.rerender(
      <Composer
        {...base}
        contextUsage={{
          usedTokens: 182_400,
          contextWindow: 1_000_000,
          inputTokens: 140_000,
          cachedTokens: 38_000,
          outputTokens: 4_400,
          updatedAt: '2026-12-08T10:00:00Z',
        }}
      />,
    )
    const neutralTrigger = screen.getByRole('button', { name: '上下文占用 18%' })
    expect(neutralTrigger.className).toContain('is-neutral')
    fireEvent.click(neutralTrigger)
    const popover = screen.getByRole('dialog', { name: '上下文占用详情' })
    expect(within(popover).getByText('182K / 1M')).toBeTruthy()
    expect(within(popover).getByText('140K')).toBeTruthy()
    expect(within(popover).getByText('38K')).toBeTruthy()
    expect(within(popover).getByText('4.4K')).toBeTruthy()
    fireEvent.click(within(popover).getByRole('button', { name: '交接开新会话' }))
    expect(onContextHandoff).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog', { name: '上下文占用详情' })).toBeNull()

    // 70%–89% renders amber warning tone
    view.rerender(<Composer {...base} contextUsage={{ usedTokens: 780_000, contextWindow: 1_000_000 }} />)
    expect(screen.getByRole('button', { name: '上下文占用 78%' }).className).toContain('is-warning')

    // >=90% renders red danger tone
    view.rerender(<Composer {...base} contextUsage={{ usedTokens: 940_000, contextWindow: 1_000_000 }} />)
    expect(screen.getByRole('button', { name: '上下文占用 94%' }).className).toContain('is-danger')

    // Missing contextWindow renders compact token count with neutral indeterminate icon (no fake progress arc)
    view.rerender(<Composer {...base} contextUsage={{ usedTokens: 42_000 }} />)
    const noWindowTrigger = screen.getByRole('button', { name: '上下文占用 42K' })
    expect(noWindowTrigger.className).toContain('is-neutral')
    expect(noWindowTrigger.querySelector('svg.is-indeterminate')).toBeTruthy()
    expect(noWindowTrigger.querySelector('circle[stroke-dasharray]')).toBeNull()
  })
})
