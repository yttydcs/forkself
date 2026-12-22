import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import {
  MemoryContractError,
  parseAccountTokensResponse,
  parseCreatedMemoryToken,
  parseMemoryHistoryResponse,
  parseMemoryItemDetail,
  parseMemoryItemSummary,
  parseMemoryLimits,
  parseMemoryScopeInfo,
  parseMemoryScopesResponse,
  parseMemorySearchResponse,
  parseMemoryToken,
  parseMemoryTreeResponse,
} from './memory-contract'
import {
  appendReferenceLink,
  buildMemoryTree,
  buildParentOptions,
  mergeRelatedHits,
  parseMemoryAliases,
  partitionMemoryTree,
  preprocessMemoryWikilinks,
  stripLeadingMatchingH1,
} from './memory-tree-helpers'

const limits = { maxContentBytes: 65536, maxItemsPerScope: 2000, maxTotalItems: 10000, maxHistoryPerItem: 10, maxTokensPerUser: 32 }
const summary = {
  id: 'mem_1a2b',
  scope: 'global',
  ownerId: 'user_1',
  status: 'active',
  title: '部署约定',
  summary: '需要部署时先读取本条',
  tags: ['deploy', 'runbook'],
  pinned: true,
  size: 128,
  version: 2,
  historyCount: 1,
  createdBy: 'user_1',
  updatedBy: 'user_1',
  createdAt: '2026-11-28T00:00:00Z',
  updatedAt: '2026-11-28T01:00:00Z',
}
const projectSummary = { ...summary, id: 'mem_2c3d', scope: 'project', projectId: 'project_1' }
const scopeInfo = { scope: 'global', name: '个人空间记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 3, archivedCount: 0 }
const token = { id: 'memtok_1a2b', name: 'Codex Desktop', prefix: 'amem_1a2b3c4d', mode: 'write', scopes: ['memory'], allowDelete: false, allScopes: true, includeGlobal: true, projectIds: [], createdAt: '2026-11-28T00:00:00Z' }

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('shared memory contract', () => {
  it('parses L0 summaries, L2 details, limits, scopes (including admin role without draftCount) and revisions', () => {
    expect(parseMemoryItemSummary(summary)).toMatchObject({ id: 'mem_1a2b', scope: 'global', tags: ['deploy', 'runbook'], version: 2 })
    expect(parseMemoryItemSummary(projectSummary)).toMatchObject({ scope: 'project', projectId: 'project_1' })
    expect(parseMemoryItemDetail({ ...projectSummary, content: '# 约定' })).toMatchObject({ content: '# 约定', projectId: 'project_1' })
    expect(parseMemoryScopeInfo(scopeInfo)).toEqual(scopeInfo)
    expect(parseMemoryScopeInfo({ ...scopeInfo, scope: 'project', projectId: 'project_1', role: 'admin' })).toMatchObject({ role: 'admin' })
    expect(parseMemoryLimits(limits)).toEqual(limits)
    expect(parseMemoryHistoryResponse({ revisions: [{ version: 1, title: '旧标题', summary: '旧简介', tags: [], content: '旧正文', size: 9, updatedBy: 'user_1', savedAt: '2026-11-27T00:00:00Z' }] }).revisions[0]).toMatchObject({ version: 1, title: '旧标题' })
  })

  it('accepts search hits, scoped PAT tokens, defaults missing scopes to memory, and parses account token limits', () => {
    const parsed = parseMemorySearchResponse({ hits: [{ item: summary, score: 4.25, snippet: '…部署…', matchedBy: ['bm25', 'title'] }], totalMatched: 1, truncated: false })
    expect(parsed.hits[0]).toMatchObject({ score: 4.25, matchedBy: ['bm25', 'title'] })
    expect(parseMemoryToken(token)).toEqual(token)
    const withoutScopes = { ...token } as Record<string, unknown>
    delete withoutScopes.scopes
    expect(parseMemoryToken(withoutScopes)).toMatchObject({ scopes: ['memory'] })
    expect(parseMemoryToken({ ...token, scopes: ['memory', 'files', 'scripts'], lastUsedAt: '2026-11-28T02:00:00Z', revokedAt: '2026-11-28T03:00:00Z' })).toMatchObject({
      scopes: ['memory', 'files', 'scripts'],
      lastUsedAt: '2026-11-28T02:00:00Z',
      revokedAt: '2026-11-28T03:00:00Z',
    })
    expect(parseAccountTokensResponse({ tokens: [token], limits: { maxTokensPerUser: 16 } })).toEqual({
      tokens: [token],
      limits: { maxTokensPerUser: 16 },
    })
    expect(parseCreatedMemoryToken({ token, secret: 'amem_plaintext' }).secret).toBe('amem_plaintext')
  })

  it('rejects malformed scopes, project bindings, draft statuses/modes, unknown token scopes and secrets', () => {
    expect(() => parseMemoryItemSummary({ ...summary, scope: 'shared' })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemSummary({ ...summary, status: 'pending' })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemSummary({ ...summary, status: 'draft' })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemSummary({ ...summary, id: 'asset_1' })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemSummary({ ...summary, projectId: 'project_1' })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemSummary({ ...projectSummary, projectId: undefined })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemDetail({ ...summary })).toThrow(MemoryContractError)
    expect(() => parseMemoryToken({ ...token, mode: 'admin' })).toThrow(MemoryContractError)
    expect(() => parseMemoryToken({ ...token, mode: 'draft' })).toThrow(MemoryContractError)
    expect(() => parseMemoryToken({ ...token, scopes: ['unknown'] })).toThrow(MemoryContractError)
    expect(() => parseMemoryToken({ ...token, projectIds: [1] })).toThrow(MemoryContractError)
    expect(() => parseCreatedMemoryToken({ token, secret: 'plain' })).toThrow(MemoryContractError)
    expect(() => parseMemoryLimits({ ...limits, maxContentBytes: 0 })).toThrow(MemoryContractError)
    expect(() => parseMemoryScopesResponse({ scopes: [{ ...scopeInfo, canWrite: 'yes' }], limits })).toThrow(MemoryContractError)
  })

  it('maps invalid memory payloads to INVALID_RESPONSE and builds list queries', async () => {
    const urls: string[] = []
    const fetcher = vi.fn(async (input: string) => {
      urls.push(input)
      return new Response(JSON.stringify({ scopes: [{ ...scopeInfo, canWrite: 'yes' }], limits }), { headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await expect(api.memoryScopes()).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 0 })

    fetcher.mockImplementation(async (input: string) => {
      urls.push(input)
      return new Response(JSON.stringify({ items: [], total: 0, hasMore: false }), { headers: { 'Content-Type': 'application/json' } })
    })
    await api.memoryItems({ scope: 'project', projectId: 'project_1', status: 'active', tag: 'api 设计', limit: 20, offset: 5 })
    expect(urls[1]).toBe('https://controller.example/api/v1/memory/items?scope=project&projectId=project_1&status=active&tag=api+%E8%AE%BE%E8%AE%A1&limit=20&offset=5')

    await api.memoryItems({ scope: 'library', libraryId: 'lib_1', status: 'active' })
    expect(urls[2]).toBe('https://controller.example/api/v1/memory/items?scope=library&libraryId=lib_1&status=active')

    expect(parseMemoryScopeInfo({ ...scopeInfo, scope: 'library', libraryId: 'lib_1', name: '领域知识库', description: '通用规范' })).toMatchObject({
      scope: 'library',
      libraryId: 'lib_1',
      name: '领域知识库',
      description: '通用规范',
    })
    expect(() => parseMemoryScopeInfo({ ...scopeInfo, scope: 'library' })).toThrow(MemoryContractError)
  })

  it('parses optional Phase 1 tree, alias, heading, link, backlink and related fields while remaining backward-compatible', async () => {
    const richSummary = {
      ...summary,
      id: 'mem_child',
      parentId: 'mem_1a2b',
      sortOrder: 10,
      aliases: ['k3s', '动态集群'],
      childCount: 2,
      linkCount: 3,
      backlinkCount: 1,
      headings: [{ level: 2, text: '扩容步骤', slug: 'scale-up', line: 5 }],
    }
    expect(parseMemoryItemSummary(richSummary)).toMatchObject({
      id: 'mem_child',
      parentId: 'mem_1a2b',
      sortOrder: 10,
      aliases: ['k3s', '动态集群'],
      childCount: 2,
      linkCount: 3,
      backlinkCount: 1,
      headings: [{ level: 2, text: '扩容步骤', slug: 'scale-up', line: 5 }],
    })

    const richDetail = parseMemoryItemDetail({
      ...richSummary,
      content: '## 扩容步骤\n参考 [表格](aib://table/tbl_1)',
      ancestors: [{ id: 'mem_1a2b', scope: 'global', title: '部署约定', summary: '根文档', childCount: 1 }],
      children: [{ id: 'mem_grandchild', title: '节点标签', summary: '子文档' }],
      links: [
        { kind: 'table', targetId: 'tbl_1', label: '表格', resolved: true, title: '集群清单' },
        { kind: 'memory', targetId: '', label: '未创建文档', resolved: false },
      ],
      backlinks: [{ id: 'mem_ref', title: '总览文档', summary: '引用来源' }],
    })
    expect(richDetail.ancestors?.[0]).toMatchObject({ id: 'mem_1a2b', title: '部署约定' })
    expect(richDetail.children?.[0]).toMatchObject({ id: 'mem_grandchild', title: '节点标签' })
    expect(richDetail.links).toHaveLength(2)
    expect(richDetail.links?.[0]).toMatchObject({ kind: 'table', targetId: 'tbl_1', resolved: true, title: '集群清单' })
    expect(richDetail.links?.[1]).toMatchObject({ kind: 'memory', targetId: '', resolved: false })
    expect(richDetail.backlinks?.[0]).toMatchObject({ id: 'mem_ref', title: '总览文档' })

    const searchWithRelated = parseMemorySearchResponse({
      hits: [{ item: richSummary, score: 5.1, snippet: '…动态集群…', matchedBy: ['alias'] }],
      related: [{ item: summary, relation: 'incoming', viaIds: ['mem_child'] }],
      totalMatched: 1,
      truncated: false,
    })
    expect(searchWithRelated.related?.[0]).toMatchObject({ relation: 'incoming', viaIds: ['mem_child'] })

    const parsedTree = parseMemoryTreeResponse({
      nodes: [{ ...summary, children: [{ ...richSummary, children: [] }] }],
      totalMatched: 2,
      truncated: false,
    })
    expect(parsedTree.nodes[0].children[0].id).toBe('mem_child')

    expect(() => parseMemoryItemSummary({ ...summary, parentId: 'bad_id' })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemDetail({ ...summary, content: 'x', links: [{ kind: 'invalid', targetId: '1', label: 'a', resolved: true }] })).toThrow(MemoryContractError)
    expect(() => parseMemorySearchResponse({ hits: [], related: [{ item: summary, relation: 'sideways', viaIds: [] }], totalMatched: 0, truncated: false })).toThrow(MemoryContractError)

    const urls: string[] = []
    const fetcher = vi.fn(async (input: string) => {
      urls.push(input)
      return new Response(JSON.stringify({ nodes: [{ ...summary, children: [] }], totalMatched: 1, truncated: false }), { headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    const treeRes = await api.memoryTree({ projectId: 'project_1', includeGlobal: false, rootId: 'mem_1a2b', depth: 3, tag: 'ops', includeHeadings: true, budgetBytes: 4096 })
    expect(treeRes.nodes).toHaveLength(1)
    expect(urls[0]).toBe('https://controller.example/api/v1/memory/tree?projectId=project_1&rootId=mem_1a2b&depth=3&tag=ops&budgetBytes=4096&includeGlobal=0&includeHeadings=1')
  })

  it('builds cycle-safe parent-child trees, excludes descendants from parent picker, and resolves wikilinks outside code blocks', () => {
    const root = parseMemoryItemSummary({ ...summary, id: 'mem_root', title: '根文档', sortOrder: 1 })
    const child = parseMemoryItemSummary({ ...summary, id: 'mem_child', parentId: 'mem_root', title: '子文档', aliases: ['child-alias'], pinned: false, sortOrder: 2 })
    const orphan = parseMemoryItemSummary({ ...summary, id: 'mem_orphan', parentId: 'mem_missing', title: '孤儿文档', pinned: false, sortOrder: 3 })
    const cycA = parseMemoryItemSummary({ ...summary, id: 'mem_cyc_a', parentId: 'mem_cyc_b', title: '循环 A', pinned: false })
    const cycB = parseMemoryItemSummary({ ...summary, id: 'mem_cyc_b', parentId: 'mem_cyc_a', title: '循环 B', pinned: false })

    const tree = buildMemoryTree([child, root, orphan, cycA, cycB])
    expect(tree.map((node) => node.id)).toContain('mem_root')
    expect(tree.map((node) => node.id)).toContain('mem_orphan')
    expect(tree.map((node) => node.id)).toContain('mem_cyc_a')
    expect(tree.map((node) => node.id)).toContain('mem_cyc_b')
    expect(tree.find((node) => node.id === 'mem_root')?.children.map((node) => node.id)).toEqual(['mem_child'])

    const optionsForRoot = buildParentOptions([root, child, orphan], 'mem_root')
    expect(optionsForRoot.map((opt) => opt.value)).toEqual(['', 'mem_orphan'])

    const md = preprocessMemoryWikilinks(
      '见 [[子文档]]、[[child-alias|自定义标签]]、[[mem_root|根]]、`[[子文档]]`\n```\n[[子文档]]\n```',
      [],
      [root, child],
    )
    expect(md).toContain('[子文档](forkself://memory/mem_child)')
    expect(md).toContain('[自定义标签](forkself://memory/mem_child)')
    expect(md).toContain('[根](forkself://memory/mem_root)')
    expect(md).toContain('`[[子文档]]`')
    expect(md).toContain('```\n[[子文档]]\n```')
  })

  it('tolerates empty heading text defensively and validates safe integer sortOrder bounds', () => {
    const withEmptyHeadings = parseMemoryItemDetail({
      ...summary,
      content: '# \n## 有效标题',
      headings: [
        { level: 1, text: '', slug: '', line: 1 },
        { level: 2, text: '   ', slug: '', line: 2 },
        { level: 2, text: ' 有效标题 ', slug: 'valid', line: 3 },
      ],
    })
    expect(withEmptyHeadings.headings).toEqual([{ level: 2, text: '有效标题', slug: 'valid', line: 3 }])

    expect(parseMemoryItemSummary({ ...summary, sortOrder: -10 }).sortOrder).toBe(-10)
    expect(parseMemoryItemSummary({ ...summary, sortOrder: 0 }).sortOrder).toBe(0)
    expect(parseMemoryItemSummary({ ...summary, sortOrder: 100 }).sortOrder).toBe(100)
    expect(() => parseMemoryItemSummary({ ...summary, sortOrder: Number.MAX_SAFE_INTEGER + 1 })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemSummary({ ...summary, sortOrder: 1.5 })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemSummary({ ...summary, sortOrder: Number.POSITIVE_INFINITY })).toThrow(MemoryContractError)
    expect(() => parseMemoryItemSummary({ ...summary, sortOrder: '10' })).toThrow(MemoryContractError)
  })

  it('resolves [[Title]] via Controller fromWikilink first, never falls back to explicit cross-scope links, skips tilde fences and escaped brackets, and appends references on a new paragraph', () => {
    const localOps = parseMemoryItemSummary({ ...summary, id: 'mem_local_ops', title: 'Ops', pinned: false })
    const parsedDetail = parseMemoryItemDetail({
      ...summary,
      content: '[[RemoteGuide]]',
      links: [
        { kind: 'memory', targetId: 'mem_other_project', label: 'Ops', resolved: true, title: 'Ops', fromWikilink: false },
        { kind: 'memory', targetId: 'mem_offpage_guide', label: 'RemoteGuide', resolved: true, title: 'RemoteGuide', fromWikilink: true },
      ],
    })
    expect(parsedDetail.links?.[0].fromWikilink).toBe(false)
    expect(parsedDetail.links?.[1].fromWikilink).toBe(true)

    const links = [
      { kind: 'memory' as const, targetId: 'mem_other_project', label: 'Ops', resolved: true, title: 'Ops', fromWikilink: false },
      { kind: 'memory' as const, targetId: 'mem_offpage_guide', label: 'RemoteGuide', resolved: true, title: 'RemoteGuide', fromWikilink: true },
      { kind: 'memory' as const, targetId: 'mem_explicit_only', label: 'CrossOnly', resolved: true, title: 'CrossOnly' },
    ]
    const md = preprocessMemoryWikilinks(
      [
        '本地优先：[[Ops]]，显式跨区：[Ops](aib://memory/mem_other_project)，权威双链：[[RemoteGuide]]，不误绑显式跨区：[[CrossOnly]]',
        '转义示例：\\[[Ops]] 与反斜杠后有效：\\\\[[Ops]]',
        '~~~markdown',
        '[[Ops]] 和 [[mem_local_ops]] 不应被改写',
        '~~~',
        '行内代码 ``[[Ops]]`` 不应被改写',
      ].join('\n'),
      links,
      [localOps],
    )
    expect(md).toContain('本地优先：[Ops](forkself://memory/mem_local_ops)，显式跨区：[Ops](aib://memory/mem_other_project)，权威双链：[RemoteGuide](forkself://memory/mem_offpage_guide)，不误绑显式跨区：[[CrossOnly]]')
    expect(md).toContain('转义示例：\\[[Ops]] 与反斜杠后有效：\\\\[Ops](forkself://memory/mem_local_ops)')
    expect(md).toContain('~~~markdown\n[[Ops]] 和 [[mem_local_ops]] 不应被改写\n~~~')
    expect(md).toContain('行内代码 ``[[Ops]]`` 不应被改写')

    const afterCodeFence = appendReferenceLink('```ts\nconst x = 1\n```', '部署清单', 'aib://table/tbl_1')
    expect(afterCodeFence).toBe('```ts\nconst x = 1\n```\n\n[部署清单](aib://table/tbl_1)')
    expect(appendReferenceLink('```ts\nconst x = 1\n```\n', '部署清单', 'aib://table/tbl_1')).toBe('```ts\nconst x = 1\n```\n\n[部署清单](aib://table/tbl_1)')
    expect(appendReferenceLink('正文\n\n', '部署清单', 'aib://table/tbl_1')).toBe('正文\n\n[部署清单](aib://table/tbl_1)')
    expect(parseMemoryAliases('release checklist, prod deploy，值班 手册\npostmortem notes\r\nRelease Checklist')).toEqual([
      'release checklist',
      'prod deploy',
      '值班 手册',
      'postmortem notes',
    ])
  })

  it('skips blockquote fences, list-nested indented code blocks and multiline code spans, preserves paginated deferred hierarchy, strips duplicate H1, and merges bidirectional related hits', () => {
    const localOps = parseMemoryItemSummary({ ...summary, id: 'mem_local_ops', title: 'Ops', pinned: false })
    const links = [
      // Explicit cross-scope link (fromWikilink omitted/false) must never resolve [[Secret]] or [[RemoteDoc]]:
      { kind: 'memory' as const, targetId: 'mem_cross', label: 'Secret', resolved: true, title: 'Actual Other Title' },
      { kind: 'memory' as const, targetId: 'mem_remote', label: 'RemoteDoc', resolved: true, title: 'RemoteDoc', fromWikilink: true },
    ]
    const md = preprocessMemoryWikilinks(
      [
        '不应误匹配显式链接：[[Secret]]，应匹配权威双链：[[RemoteDoc]]',
        '> ```ts',
        '> [[Ops]]',
        '> ```',
        '> ~~~',
        '> [[Ops]]',
        '> ~~~',
        '',
        '    [[Ops]]',
        '',
        '- 列表项',
        '    [[Ops]]',
        '',
        '      [[Ops]]',
        '',
        '1. 编号列表项',
        '',
        '       [[Ops]]',
        '',
        '跨行行内代码 `第一行',
        '[[Ops]]',
        '第三行` 之后 [[Ops]]',
      ].join('\n'),
      links,
      [localOps],
    )
    expect(md).toContain('不应误匹配显式链接：[[Secret]]，应匹配权威双链：[RemoteDoc](forkself://memory/mem_remote)')
    expect(md).toContain('> ```ts\n> [[Ops]]\n> ```')
    expect(md).toContain('> ~~~\n> [[Ops]]\n> ~~~')
    expect(md).toContain('\n\n    [[Ops]]\n\n')
    expect(md).toContain('- 列表项\n    [Ops](forkself://memory/mem_local_ops)')
    expect(md).toContain('\n\n      [[Ops]]\n\n')
    expect(md).toContain('1. 编号列表项\n\n       [[Ops]]\n\n')
    expect(md).toContain('跨行行内代码 `第一行\n[[Ops]]\n第三行` 之后 [Ops](forkself://memory/mem_local_ops)')

    // Paginated tree keeps unloaded-parent children out of roots until remaining pages load
    const rootDoc = parseMemoryItemSummary({ ...summary, id: 'mem_root_p', title: '根文档' })
    const deferredChild = parseMemoryItemSummary({ ...summary, id: 'mem_child_p', parentId: 'mem_unloaded_parent', title: '延迟父节点子文档', pinned: false })
    const deferredGrand = parseMemoryItemSummary({ ...summary, id: 'mem_grand_p', parentId: 'mem_child_p', title: '延迟孙文档', pinned: false })
    const paged = partitionMemoryTree([rootDoc, deferredChild, deferredGrand], true)
    expect(paged.roots.map((n) => n.id)).toEqual(['mem_root_p'])
    expect(paged.deferredNodes.map((n) => n.id)).toEqual(['mem_child_p'])
    expect(paged.deferredNodes[0].children.map((n) => n.id)).toEqual(['mem_grand_p'])
    const complete = partitionMemoryTree([rootDoc, deferredChild, deferredGrand], false)
    expect(complete.deferredNodes).toHaveLength(0)
    expect(complete.roots.map((n) => n.id)).toEqual(['mem_root_p', 'mem_child_p'])

    expect(stripLeadingMatchingH1('# 研发手册\n\n## 目录\n正文', '研发手册')).toBe('## 目录\n正文')
    expect(stripLeadingMatchingH1('# 其他标题\n\n正文', '研发手册')).toBe('# 其他标题\n\n正文')

    const merged = mergeRelatedHits([
      { item: localOps, relation: 'outgoing', viaIds: ['mem_a'] },
      { item: localOps, relation: 'incoming', viaIds: ['mem_b', 'mem_a'] },
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ relation: 'both', viaIds: ['mem_a', 'mem_b'] })
  })

  it('prevents [[Runbook|Ops]] from hijacking [[Ops]] and preserves wikilinks on list marker lines with 5+ spaces or tab-indented code', () => {
    const localOps = parseMemoryItemSummary({ ...summary, id: 'mem_local_ops', title: 'Ops', pinned: false })
    const runbookLink = {
      kind: 'memory' as const,
      targetId: 'mem_runbook',
      label: 'Ops',
      resolved: true,
      title: 'Runbook',
      fromWikilink: true,
    }
    // Without local Ops: [[Runbook|Ops]] resolves to mem_runbook, while [[Ops]] stays unresolved (not hijacked by label "Ops").
    expect(preprocessMemoryWikilinks('[[Runbook|Ops]] [[Ops]]', [runbookLink], [])).toBe(
      '[Ops](forkself://memory/mem_runbook) [[Ops]]',
    )
    // With local Ops: [[Runbook|Ops]] resolves to mem_runbook, while [[Ops]] resolves to mem_local_ops.
    expect(preprocessMemoryWikilinks('[[Runbook|Ops]] [[Ops]]', [runbookLink], [localOps])).toBe(
      '[Ops](forkself://memory/mem_runbook) [Ops](forkself://memory/mem_local_ops)',
    )

    // List marker lines starting an indented code block (5+ spaces or tab expansion >= 5 cols) remain untouched:
    const listCodeMd = [
      '-     [[mem_local_ops]]',
      '-\t\t[[mem_local_ops]]',
      '- [[Ops]]',
    ].join('\n')
    expect(preprocessMemoryWikilinks(listCodeMd, [], [localOps])).toBe(
      [
        '-     [[mem_local_ops]]',
        '-\t\t[[mem_local_ops]]',
        '- [Ops](forkself://memory/mem_local_ops)',
      ].join('\n'),
    )
  })

  it('parses hidden provenance sources and passes includeSources only when explicitly requested', async () => {
    const parsedSummary = parseMemoryItemSummary({ ...summary, sourceCount: 2 })
    expect(parsedSummary.sourceCount).toBe(2)

    const parsedDetail = parseMemoryItemDetail({
      ...summary,
      sourceCount: 2,
      content: '# Clean body',
      sources: [
        { kind: 'code', path: 'repo/server/internal/a.go', label: '核心实现' },
        { kind: 'doc', path: 'docs/specs/a.md' },
      ],
    })
    expect(parsedDetail.sources).toEqual([
      { kind: 'code', path: 'repo/server/internal/a.go', label: '核心实现' },
      { kind: 'doc', path: 'docs/specs/a.md' },
    ])
    expect(() =>
      parseMemoryItemDetail({ ...summary, content: 'x', sources: [{ kind: 'bad', path: 'a' }] }),
    ).toThrow(MemoryContractError)

    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        urls.push(input)
        return new Response(
          JSON.stringify({ item: { ...summary, sourceCount: 1, content: 'clean' } }),
          { headers: { 'Content-Type': 'application/json' } },
        )
      }),
    )
    const api = new PlatformApi('https://controller.example')
    await api.memoryItem(summary.id)
    await api.memoryItem(summary.id, undefined, { includeSources: true })
    expect(urls).toEqual([
      `https://controller.example/api/v1/memory/items/${summary.id}`,
      `https://controller.example/api/v1/memory/items/${summary.id}?includeSources=true`,
    ])
  })
})
