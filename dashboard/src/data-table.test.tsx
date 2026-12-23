import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { Composer } from './composer'
import { filterReferenceOptions } from './composer-helpers'
import type { ComposerReferenceOption } from './composer-helpers'
import { DataTableView } from './data-table-view'
import { InformationWorkspace } from './memory-workspace'
import { PublicTableShareView } from './public-table-share-view'
import { TableColumnModal } from './table-column-modal'
import { TablePresenceBar } from './table-presence-bar'
import { CSV_IMPORT_MAX_ROWS_PER_BATCH, chunkImportedRows } from './table-row-drawer'
import { TableShareModal } from './table-share-modal'
import {
  resolveTableImageUrl,
} from './table-contract'
import {
  resolvePreviewOrderForDrag,
  stepAnimatedPositions,
  stepColumnSprings,
} from './table-canvas-engine'
import type {
  TableColumn,
  TablePermissions,
  TableQueryInput,
  TableRow,
  TableShare,
  TableSnapshot,
  TableSummary,
} from './table-contract'
import { ToastProvider } from './toast'
import type { Member, Project } from './types'

const baseColumns: TableColumn[] = [
  { id: 'col_title', name: '任务名称', type: 'primary_text', ord: 0, unique: true, esSlot: 'txt_0', config: {} },
  {
    id: 'col_status',
    name: '状态',
    type: 'single_select',
    ord: 1,
    unique: false,
    esSlot: 'kw_1',
    config: {
      options: [
        { id: 'opt_todo', label: '待办', color: 'slate' },
        { id: 'opt_done', label: '完成', color: 'green' },
      ],
    },
  },
  { id: 'col_budget', name: '预算', type: 'number', ord: 2, unique: false, esSlot: 'num_1', config: {} },
  {
    id: 'col_tags',
    name: '标签',
    type: 'multi_select',
    ord: 3,
    unique: false,
    esSlot: 'kw_2',
    config: {
      options: [
        { id: 'opt_fe', label: '前端', color: 'blue' },
        { id: 'opt_be', label: '后端', color: 'purple' },
      ],
    },
  },
  {
    id: 'col_rel',
    name: '关联客户',
    type: 'relation',
    ord: 4,
    unique: false,
    esSlot: 'rel_1',
    config: { targetTableId: 'tbl_customers' },
  },
  {
    id: 'col_lookup',
    name: '客户等级',
    type: 'lookup',
    ord: 5,
    unique: false,
    config: { relationColId: 'col_rel', targetColumnId: 'col_tier' },
  },
]

const sampleTable: TableSummary = {
  id: 'tbl_tasks',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: '研发任务表',
  description: '追踪研发排期',
  primaryColId: 'col_title',
  schemaVersion: 2,
  revision: 5,
  rowEstimate: 2,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-04T00:00:00Z',
  columns: baseColumns,
}

const customerTable: TableSummary = {
  id: 'tbl_customers',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: '客户档案',
  description: '企业客户',
  primaryColId: 'col_cname',
  schemaVersion: 1,
  revision: 3,
  rowEstimate: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-04T00:00:00Z',
  columns: [
    { id: 'col_cname', name: '客户名', type: 'primary_text', ord: 0, unique: true, esSlot: 'txt_0', config: {} },
    { id: 'col_tier', name: '等级', type: 'text', ord: 1, unique: false, esSlot: 'txt_1', config: {} },
  ],
}

const fullPerms: TablePermissions = { canWriteRows: true, canManageSchema: true, canShare: true }

const sampleRows: TableRow[] = [
  {
    id: 'row_1',
    rowSeq: 1,
    version: 1,
    cells: {
      col_title: '实现虚拟滚动',
      col_status: 'opt_done',
      col_budget: 12000,
      col_tags: ['opt_fe'],
      col_rel: [{ tableId: 'tbl_customers', id: 'row_cust_1', title: '星辰科技' }],
      col_lookup: ['VIP'],
    },
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-04T00:00:00Z',
  },
  {
    id: 'row_2',
    rowSeq: 2,
    version: 1,
    cells: {
      col_title: '权限隔离测试',
      col_status: 'opt_todo',
      col_budget: 8000,
      col_tags: ['opt_be'],
      col_rel: [{ id: '', title: '受限关联', restricted: true }],
      col_lookup: [{ title: '受限关联', restricted: true }],
    },
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-04T00:00:00Z',
  },
]

const sampleProjects: Project[] = [
  { id: 'project_1', name: '核心平台', ownerId: 'user_1', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z', myRole: 'owner' },
]

const sampleMembers: Member[] = [
  { user: { id: 'user_1', name: 'Owner', email: 'owner@example.test' }, role: 'owner', joinedAt: '2026-12-01T00:00:00Z' },
  { user: { id: 'user_2', name: 'Alice', email: 'alice@example.test' }, role: 'editor', joinedAt: '2026-12-01T00:00:00Z' },
]

function makeApi(): PlatformApi {
  const api = new PlatformApi('https://controller.example')
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'user_1', name: 'Owner', email: 'owner@example.test' })
  return api
}

function mockCollabSockets() {
  const sockets: FakeCollabSocket[] = []
  class FakeCollabSocket {
    static mock = true
    static OPEN = 1
    readyState = 1
    onopen: (() => void) | null = null
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: ((event: { code: number }) => void) | null = null

    constructor(public url: string) {
      sockets.push(this)
      queueMicrotask(() => this.onopen?.())
    }

    send() {}

    receive(message: object) {
      this.onmessage?.({ data: JSON.stringify(message) })
    }

    close() {
      this.readyState = 3
      this.onclose?.({ code: 1006 })
    }
  }
  vi.stubGlobal('WebSocket', FakeCollabSocket)
  return sockets
}

const sampleQueryPage = {
  rows: sampleRows,
  nextCursor: '',
  hasMore: false,
  total: sampleRows.length,
  totalExact: true,
  revision: sampleTable.revision,
  columns: baseColumns,
}

function mockCollabTable() {
  const sockets = mockCollabSockets()
  const api = makeApi()
  vi.spyOn(api, 'table').mockResolvedValue({ table: sampleTable, permissions: fullPerms })
  vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })
  const query = vi.spyOn(api, 'queryTableRows').mockResolvedValue(sampleQueryPage)
  const { container } = render(
    <ToastProvider>
      <DataTableView api={api} table={sampleTable} permissions={fullPerms} currentUserId="user_1" />
    </ToastProvider>,
  )
  return { api, container, query, sockets }
}

type CanvasDrawRecord = {
  paints: number
  clears: number
  texts: string[]
  imageCount: number
  strokeRects: Array<{ x: number; y: number; w: number; h: number }>
}

const canvasRecords = new WeakMap<HTMLCanvasElement, CanvasDrawRecord>()

function getCanvasTexts(container: ParentNode = document): string[] {
  const canvases = Array.from(container.querySelectorAll('canvas.data-table-canvas-surface')) as HTMLCanvasElement[]
  const out: string[] = []
  for (const c of canvases) {
    const rec = canvasRecords.get(c)
    if (rec) out.push(...rec.texts)
  }
  return out
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 1400 } })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return 540 } })

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, contextId: string) {
    if (contextId !== '2d') return null
    let rec = canvasRecords.get(this)
    if (!rec) {
      rec = { paints: 0, clears: 0, texts: [], imageCount: 0, strokeRects: [] }
      canvasRecords.set(this, rec)
    }
    const ctx = {
      canvas: this,
      font: '12.5px sans-serif',
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      arcTo: vi.fn(),
      rect: vi.fn(),
      roundRect: vi.fn(),
      clip: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      setLineDash: vi.fn(),
      clearRect: vi.fn((x: number, y: number, w: number, h: number) => {
        rec!.clears += 1
        if (x === 0 && y === 0 && w >= 400 && h >= 200) {
          rec!.texts = []
          rec!.imageCount = 0
          rec!.strokeRects = []
        }
      }),
      fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
        if (x === 0 && y === 0 && w >= 900 && h >= 400) {
          rec!.paints += 1
          rec!.texts = []
          rec!.imageCount = 0
          rec!.strokeRects = []
        }
      }),
      strokeRect: vi.fn((x: number, y: number, w: number, h: number) => {
        rec!.strokeRects.push({ x, y, w, h })
      }),
      fillText: vi.fn((text: string) => {
        rec!.texts.push(String(text))
      }),
      measureText: vi.fn((text: string) => ({ width: String(text).length * 7 })),
      drawImage: vi.fn(() => {
        rec!.imageCount += 1
      }),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    }
    return ctx as unknown as RenderingContext
  } as unknown as typeof HTMLCanvasElement.prototype.getContext)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Data Tables Phase 2 frontend', () => {
  it('creates personal tables inside InformationWorkspace and switches directly to the new grid', async () => {
    const api = makeApi()
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({
      scopes: [{ scope: 'global', name: '全局记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 0, archivedCount: 0 }],
      limits: { maxContentBytes: 65536, maxItemsPerScope: 2000, maxTotalItems: 10000, maxHistoryPerItem: 10, maxTokensPerUser: 32 },
    })
    vi.spyOn(api, 'memoryItems').mockResolvedValue({ items: [], total: 0, hasMore: false })
    vi.spyOn(api, 'tables').mockImplementation(async (params) => {
      if (params?.scope === 'project') return { tables: [sampleTable] }
      return { tables: [] }
    })
    const createdTable: TableSummary = {
      ...sampleTable,
      id: 'tbl_personal_new',
      scope: 'personal',
      projectId: undefined,
      name: '个人待办',
      columns: [baseColumns[0]],
    }
    const createSpy = vi.spyOn(api, 'createTable').mockResolvedValue({ table: createdTable })
    vi.spyOn(api, 'table').mockResolvedValue({ table: createdTable, permissions: fullPerms })
    vi.spyOn(api, 'queryTableRows').mockResolvedValue({
      rows: [],
      nextCursor: '',
      hasMore: false,
      total: 0,
      totalExact: true,
      revision: 1,
      columns: createdTable.columns,
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })

    render(<InformationWorkspace api={api} active projects={sampleProjects} currentUserId="user_1" />)

    const createBtn = await screen.findByRole('button', { name: '新建个人表格' })
    fireEvent.click(createBtn)

    fireEvent.change(screen.getByLabelText(/表格名称/), { target: { value: '个人待办' } })
    fireEvent.click(screen.getByRole('button', { name: '创建表格' }))

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
        scope: 'personal',
        name: '个人待办',
        primaryColumnName: '名称',
      }))
    })
    expect(await screen.findByRole('grid', { name: '个人待办' })).toBeTruthy()
  })

  it('adds and configures single_select, relation, and lookup columns via TableColumnModal', async () => {
    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: customerTable, permissions: fullPerms })
    const createColSpy = vi.spyOn(api, 'createTableColumn').mockImplementation(async (_tid, input) => ({
      table: {
        ...sampleTable,
        revision: sampleTable.revision + 1,
        columns: [
          ...sampleTable.columns,
          { id: 'col_new', name: input.name ?? '新列', type: input.type ?? 'text', ord: 6, unique: Boolean(input.unique), config: input.config ?? {} },
        ],
      },
      column: { id: 'col_new', name: input.name ?? '新列', type: input.type ?? 'text', ord: 6, unique: Boolean(input.unique), config: input.config ?? {} },
      revision: sampleTable.revision + 1,
    }))
    const onSaved = vi.fn()

    render(
      <ToastProvider>
        <TableColumnModal
          api={api}
          table={sampleTable}
          availableTables={[sampleTable, customerTable]}
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </ToastProvider>,
    )

    // Switch type to lookup -> select relation column -> select target column
    fireEvent.change(screen.getByLabelText(/列名称/), { target: { value: '引用客户名' } })
    fireEvent.click(screen.getByRole('button', { name: /列类型/ }))
    fireEvent.click(screen.getByRole('option', { name: '关联查找' }))

    fireEvent.click(screen.getByRole('button', { name: /来源关联列/ }))
    fireEvent.click(screen.getByRole('option', { name: '关联客户' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /查找目标列/ })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: /查找目标列/ }))
    fireEvent.click(screen.getByRole('option', { name: /等级/ }))

    fireEvent.click(screen.getByRole('button', { name: '添加列' }))

    await waitFor(() => {
      expect(createColSpy).toHaveBeenCalledWith('tbl_tasks', expect.objectContaining({
        name: '引用客户名',
        type: 'lookup',
        config: { relationColId: 'col_rel', targetColumnId: 'col_tier' },
      }))
    })
    expect(onSaved).toHaveBeenCalled()
  })

  it('virtualizes large row sets, edits cells inline with causal minRevision, filters/sorts, and opens row drawer with backlinks', async () => {
    const api = makeApi()
    const bigRows: TableRow[] = Array.from({ length: 500 }, (_, i) => ({
      id: `row_big_${i + 1}`,
      rowSeq: i + 1,
      version: 1,
      cells: {
        col_title: i === 0 ? '实现虚拟滚动' : `任务 #${i + 1}`,
        col_status: i % 2 === 0 ? 'opt_done' : 'opt_todo',
        col_budget: (i + 1) * 100,
        col_tags: ['opt_fe'],
        col_rel: i === 0
          ? [{ tableId: 'tbl_customers', id: 'row_cust_1', title: '星辰科技' }]
          : [{ id: '', title: '受限关联', restricted: true }],
        col_lookup: i === 0 ? ['VIP'] : [{ title: '受限关联', restricted: true }],
      },
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-04T00:00:00Z',
    }))

    vi.spyOn(api, 'table').mockImplementation(async (id) =>
      id === 'tbl_customers'
        ? { table: customerTable, permissions: fullPerms }
        : { table: sampleTable, permissions: fullPerms },
    )
    const queryInputs: TableQueryInput[] = []
    vi.spyOn(api, 'queryTableRows').mockImplementation(async (_id, input = {}) => {
      queryInputs.push(input)
      return {
        rows: bigRows,
        nextCursor: 'cursor_page_2',
        hasMore: true,
        total: 1_000_000,
        totalExact: true,
        revision: Math.max(5, input.minRevision ?? 5),
        columns: baseColumns,
      }
    })
    const patchSpy = vi.spyOn(api, 'patchTableRows').mockResolvedValue({ updated: 1, revision: 9 })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })
    vi.spyOn(api, 'tableRow').mockResolvedValue({
      row: {
        id: 'row_cust_1',
        rowSeq: 1,
        version: 1,
        cells: { col_cname: '星辰科技', col_tier: 'VIP' },
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-04T00:00:00Z',
      },
      backlinks: [
        { tableId: 'tbl_tasks', tableName: '研发任务表', rowId: 'row_big_1', columnId: 'col_rel', title: '实现虚拟滚动' },
      ],
    })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={sampleTable}
          permissions={fullPerms}
          availableTables={[sampleTable, customerTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    // Total count displays formatted 1,000,000 rows, while Canvas paints only virtualized window (< 30 rows, NOT 500!) and mounts ZERO .data-table-cell DOM nodes!
    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('实现虚拟滚动')
    })
    expect(screen.getByText('1,000,000')).toBeTruthy()
    expect(container.querySelectorAll('.data-table-viewport .data-table-cell')).toHaveLength(0)
    const painted = getCanvasTexts(container)
    expect(painted).toContain('受限关联')
    expect(painted).not.toContain('任务 #400')

    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    expect(canvas).toBeTruthy()
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })

    // The Canvas edit commits locally, and the next filter query uses its revision.
    fireEvent.doubleClick(canvas, { clientX: 160, clientY: 18 })
    const editInput = screen.getByLabelText('编辑 任务名称')
    fireEvent.change(editInput, { target: { value: '实现 10M 行虚拟滚动' } })
    fireEvent.keyDown(editInput, { key: 'Enter' })

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith('tbl_tasks', [
        { rowId: 'row_big_1', expectedVersion: 1, cells: { col_title: '实现 10M 行虚拟滚动' } },
      ])
    })
    await waitFor(() => {
      expect(screen.queryByText('正在保存修改…')).toBeNull()
    })
    expect(queryInputs.some((q) => q.minRevision === 9)).toBe(false)

    // Open Filter popover & apply gt, has_any, and links_to conditions
    const pickSelect = async (label: string, optionText: string | RegExp) => {
      const trigger = screen.getByRole('combobox', { name: label })
      fireEvent.keyDown(trigger, { key: 'ArrowDown' })
      fireEvent.click(await screen.findByRole('option', { name: optionText }))
    }
    fireEvent.click(screen.getByRole('button', { name: /筛选/ }))
    fireEvent.click(screen.getByRole('button', { name: /添加条件/ }))
    await pickSelect('条件 1 列', '预算')
    await pickSelect('条件 1 操作符', '大于')
    fireEvent.change(screen.getByLabelText('条件 1 值'), { target: { value: '5000' } })
    fireEvent.click(screen.getByRole('button', { name: /添加条件/ }))
    await pickSelect('条件 2 列', '标签')
    await pickSelect('条件 2 操作符', '包含任一')
    fireEvent.change(screen.getByLabelText('条件 2 值'), { target: { value: 'opt_fe' } })
    fireEvent.click(screen.getByRole('button', { name: /添加条件/ }))
    await pickSelect('条件 3 列', '关联客户')
    await pickSelect('条件 3 操作符', '关联到记录')
    fireEvent.change(screen.getByLabelText('条件 3 值'), { target: { value: 'row_cust_1' } })
    fireEvent.click(screen.getByRole('button', { name: '应用筛选' }))

    await waitFor(() => {
      expect(queryInputs.some((q) => {
        if (q.minRevision !== 9 || !q.filter || !('conditions' in q.filter)) return false
        const serialized = JSON.stringify(q.filter)
        return (
          serialized.includes('"col_budget"') &&
          serialized.includes('"gt"') &&
          serialized.includes('"has_any"') &&
          serialized.includes('"links_to"')
        )
      })).toBe(true)
    })

    // Multi-sort popover sends sort spec to query
    fireEvent.click(screen.getByRole('button', { name: /排序/ }))
    fireEvent.click(screen.getByRole('button', { name: /添加排序/ }))
    await pickSelect('排序 1 列', '预算')
    await pickSelect('排序 1 方向', /降序/)
    fireEvent.click(screen.getByRole('button', { name: '应用排序' }))

    await waitFor(() => {
      expect(queryInputs.some((q) => q.sort?.some((s) => s.columnId === 'col_budget' && s.direction === 'desc'))).toBe(true)
    })

    // Click relation chip on Row 1 ('星辰科技' after desc budget sort: reload without sort or click Row 1 expand / relation chip)
    // Note: after sorting col_budget DESC (50000 -> 100), row_big_1 (budget 100) moved to bottom, so clear sort or open customer row via quick search!
    fireEvent.change(screen.getByLabelText('快速搜索主列'), { target: { value: '实现虚拟滚动' } })
    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('星辰科技')
    })
    const latestCanvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(latestCanvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })
    fireEvent.click(latestCanvas, { clientX: 846, clientY: 18 })
    const drawer = await screen.findByRole('dialog', { name: /记录详情/ })
    expect(within(drawer).getByText(/被引用记录（1）/)).toBeTruthy()
    expect(within(drawer).getByText(/来自表格「研发任务表」/)).toBeTruthy()
  })

  it('manages project & public shares with snapshot creation inside TableShareModal and renders PublicTableShareView', async () => {
    const api = makeApi()
    const createdSnapshot: TableSnapshot = {
      id: 'tsnap_q2',
      tableId: 'tbl_tasks',
      name: 'Q2 冻结快照',
      rowCount: 2,
      chunkCount: 1,
      createdBy: 'user_1',
      createdAt: '2026-12-04T01:00:00Z',
    }
    const createdShare: TableShare = {
      id: 'tshare_pub_1',
      tableId: 'tbl_tasks',
      mode: 'public',
      contentMode: 'snapshot',
      snapshotId: 'tsnap_q2',
      permission: 'read',
      shareToken: 'tsharetok_abc123',
      permanent: false,
      expiresAt: '2026-12-11T01:00:00Z',
      unlimitedViews: true,
      maxViews: 0,
      viewCount: 0,
      createdAt: '2026-12-04T01:01:00Z',
    }
    vi.spyOn(api, 'listTableShares').mockResolvedValue([])
    vi.spyOn(api, 'listTableSnapshots').mockResolvedValue([])
    const snapSpy = vi.spyOn(api, 'createTableSnapshot').mockResolvedValue(createdSnapshot)
    const shareSpy = vi.spyOn(api, 'createTableShare').mockResolvedValue({ share: createdShare, revision: 6 })

    const { unmount } = render(
      <ToastProvider>
        <TableShareModal
          api={api}
          table={sampleTable}
          origin="https://controller.example"
          currentUserId="user_1"
          members={sampleMembers}
          onClose={vi.fn()}
        />
      </ToastProvider>,
    )

    // Switch to public + snapshot, create a snapshot inline, then create share link
    fireEvent.click(screen.getByRole('button', { name: /公开链接/ }))
    fireEvent.click(screen.getByRole('button', { name: /内容模式/ }))
    fireEvent.click(screen.getByRole('option', { name: /静态快照/ }))

    fireEvent.change(screen.getByLabelText('新快照名称'), { target: { value: 'Q2 冻结快照' } })
    fireEvent.click(screen.getByRole('button', { name: '创建新快照' }))

    await waitFor(() => {
      expect(snapSpy).toHaveBeenCalledWith('tbl_tasks', 'Q2 冻结快照')
    })

    fireEvent.click(screen.getByRole('button', { name: '生成公开链接' }))
    await waitFor(() => {
      expect(shareSpy).toHaveBeenCalledWith('tbl_tasks', expect.objectContaining({
        mode: 'public',
        contentMode: 'snapshot',
        snapshotId: 'tsnap_q2',
        permission: 'read',
      }))
    })
    expect((screen.getByLabelText('公开分享链接') as HTMLInputElement).value).toContain('?tableShare=tsharetok_abc123')
    unmount()

    // Now mount PublicTableShareView for ?tableShare=tsharetok_abc123
    vi.spyOn(api, 'openPublicTableShare').mockResolvedValue({
      table: sampleTable,
      share: createdShare,
      viewToken: 'vt_table_1',
      permissions: { canWriteRows: false, canManageSchema: false, canShare: false },
    })
    vi.spyOn(api, 'queryPublicTableShare').mockResolvedValue({
      rows: sampleRows,
      nextCursor: '',
      hasMore: false,
      total: 2,
      totalExact: true,
      revision: 5,
      columns: baseColumns,
    })
    vi.spyOn(api, 'publicTableSharePresence').mockResolvedValue({
      viewers: [
        { id: 'public:v_self', name: '访客 A', seenAt: '2026-12-04T02:00:00Z' },
        { id: 'user_2', name: 'Alice', focusRowId: 'row_1', seenAt: '2026-12-04T02:00:00Z' },
      ],
    })

    const onEnterWorkspace = vi.fn()
    const view = render(
      <PublicTableShareView
        api={api}
        shareToken="tsharetok_abc123"
        onEnterWorkspace={onEnterWorkspace}
      />,
    )

    await waitFor(() => {
      expect(getCanvasTexts(view.container)).toContain('实现虚拟滚动')
    })
    expect(screen.getByText('静态快照 · 固定顺序')).toBeTruthy()
    // Snapshot share hides add-row & filter buttons
    expect(screen.queryByRole('button', { name: /新增行/ })).toBeNull()
    // Anonymous share view omits 进入工作台查看 and shows circular avatar trigger with viewer list
    expect(screen.queryByRole('button', { name: /进入工作台查看/ })).toBeNull()
    expect(view.container.querySelector('.public-share-visitor-chip')).toBeNull()
    const avatarBtn = await screen.findByRole('button', { name: /在线协作者/ })
    fireEvent.click(avatarBtn)
    const viewerDialog = screen.getByRole('dialog', { name: '在线协作者列表' })
    expect(within(viewerDialog).getByText(/正在查看 \d+ 人/)).toBeTruthy()
    fireEvent.keyDown(viewerDialog, { key: 'Escape' })

    // Authenticated user sees 进入工作台查看 and receives target tableId on click
    view.rerender(
      <PublicTableShareView
        api={api}
        shareToken="tsharetok_abc123"
        currentUser={{ id: 'user_1', name: '管理员', email: 'admin@example.com' }}
        onEnterWorkspace={onEnterWorkspace}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /进入工作台查看/ }))
    expect(onEnterWorkspace).toHaveBeenCalledWith(sampleTable.id)
  })

  it('hides TablePresenceBar when solo viewer and shows avatar stack with row jump when another collaborator joins', () => {
    const onJump = vi.fn()
    const { container, rerender } = render(
      <TablePresenceBar
        viewers={[{ id: 'user_1', name: 'Owner', focusRowId: 'row_1', seenAt: '2026-12-04T02:00:00Z' }]}
        selfViewerId="user_1"
        shareFocus
        onShareFocusChange={vi.fn()}
        onJumpToRow={onJump}
      />,
    )
    expect(container.firstChild).toBeNull()

    rerender(
      <TablePresenceBar
        viewers={[
          { id: 'user_1', name: 'Owner', focusRowId: 'row_1', seenAt: '2026-12-04T02:00:00Z' },
          { id: 'user_2', name: 'Alice', focusRowId: 'row_2', seenAt: '2026-12-04T02:00:00Z' },
        ]}
        selfViewerId="user_1"
        shareFocus
        onShareFocusChange={vi.fn()}
        rowLabelForId={(id) => (id === 'row_2' ? '第 2 行 · 权限隔离测试' : undefined)}
        onJumpToRow={onJump}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '在线协作者（2 人）' }))
    expect(screen.getByText('正在查看 2 人')).toBeTruthy()
    expect(screen.getByText('展示位置')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '定位到 Alice 正在查看的行' }))
    expect(onJump).toHaveBeenCalledWith('row_2')
  })

  it('supports @表格 reference filtering and selection inside Composer', async () => {
    const options: ComposerReferenceOption[] = [
      { kind: 'memory', id: 'mem_1', label: '部署约定', sublabel: '全局记忆' },
      { kind: 'table', id: 'tbl_tasks', label: '研发任务表', sublabel: '核心平台 · 2 行' },
    ]
    expect(filterReferenceOptions(options, '', 'table')).toEqual([options[1]])

    const onSubmit = vi.fn()
    let text = '@研发'
    const { rerender } = render(
      <Composer
        value={text}
        onChange={(next) => { text = next }}
        onSubmit={onSubmit}
        placeholder="输入消息…"
        canSend
        referenceOptions={options}
      />,
    )

    const textarea = screen.getByRole('combobox') as HTMLTextAreaElement
    textarea.focus()
    textarea.setSelectionRange(3, 3)
    fireEvent.select(textarea)

    const tableFilterBtn = await screen.findByRole('button', { name: '表格' })
    fireEvent.click(tableFilterBtn)
    const optionBtn = await screen.findByRole('option', { name: /研发任务表/ })
    fireEvent.click(optionBtn)

    await act(async () => {
      rerender(
        <Composer
          value={text}
          onChange={(next) => { text = next }}
          onSubmit={onSubmit}
          placeholder="输入消息…"
          canSend
          referenceOptions={options}
        />,
      )
    })
    expect(text).toContain('@研发任务表')
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      references: [expect.objectContaining({ kind: 'table', id: 'tbl_tasks' })],
    }))
  })

  it('chunks > 20,000-row CSV imports into sequential 10,000-row / 16 MiB batches with live progress, final minRevision, and partial-failure reporting', async () => {
    // Pure chunking checks: row cap (10,000) and byte cap (UTF-8 multi-byte safe)
    const manyRows = Array.from({ length: 21200 }, (_, i) => ({ col_title: `行-${i + 1}` }))
    const rowBatches = chunkImportedRows(manyRows)
    expect(CSV_IMPORT_MAX_ROWS_PER_BATCH).toBe(10000)
    expect(rowBatches.map((b) => b.length)).toEqual([10000, 10000, 1200])

    const fatRows = Array.from({ length: 10 }, (_, i) => ({ col_title: `${i}-` + '中'.repeat(200) }))
    const byteBatches = chunkImportedRows(fatRows, { maxRows: 10000, maxBytes: 1800 })
    expect(byteBatches.length).toBeGreaterThan(3)
    expect(byteBatches.reduce((sum, b) => sum + b.length, 0)).toBe(10)

    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: sampleTable, permissions: fullPerms })
    const queryInputs: TableQueryInput[] = []
    vi.spyOn(api, 'queryTableRows').mockImplementation(async (_id, input = {}) => {
      queryInputs.push(input)
      return {
        rows: [],
        nextCursor: '',
        hasMore: false,
        total: 0,
        totalExact: true,
        revision: Math.max(5, input.minRevision ?? 5),
        columns: baseColumns,
      }
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })

    // Deferred resolver for batch 2 so we can observe live progress "正在导入 10,000 / 21,200 行…"
    let resolveBatch2!: (value: { inserted: number; rowIds: string[]; revision: number }) => void
    const batch2Promise = new Promise<{ inserted: number; rowIds: string[]; revision: number }>((resolve) => {
      resolveBatch2 = resolve
    })
    const batchSizes: number[] = []
    const appendSpy = vi.spyOn(api, 'appendTableRows').mockImplementation(async (_id, rows) => {
      batchSizes.push(rows.length)
      if (batchSizes.length === 1) return { inserted: rows.length, rowIds: [], revision: 11 }
      if (batchSizes.length === 2) return batch2Promise
      return { inserted: rows.length, rowIds: [], revision: 13 }
    })

    const csvText = ['任务名称', ...Array.from({ length: 21200 }, (_, i) => `任务_${i + 1}`)].join('\n')

    render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={sampleTable}
          permissions={fullPerms}
          availableTables={[sampleTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => expect(queryInputs.length).toBeGreaterThan(0))

    // Open CSV Import modal and paste 21,200 rows
    fireEvent.click(screen.getByRole('button', { name: /导入/ }))
    const importDialog = within(await screen.findByRole('dialog', { name: /导入 CSV/ }))
    fireEvent.change(importDialog.getByLabelText(/CSV 或 TSV 内容/), { target: { value: csvText } })
    expect(importDialog.getByText(/预计导入/)).toBeTruthy()
    expect(importDialog.getByRole('button', { name: '导入 21,200 行' })).toBeTruthy()

    fireEvent.click(importDialog.getByRole('button', { name: '导入 21,200 行' }))

    // After batch 1 resolves, live progress shows 10,000 / 21,200 while batch 2 is pending
    await waitFor(() => {
      expect(importDialog.getByRole('status').textContent).toContain('正在导入 10,000 / 21,200 行…')
    })
    expect(batchSizes).toEqual([10000, 10000])

    // Resolve batch 2 -> batch 3 runs sequentially -> final minRevision=13
    resolveBatch2({ inserted: 10000, rowIds: [], revision: 12 })

    await waitFor(() => {
      expect(appendSpy).toHaveBeenCalledTimes(3)
      expect(batchSizes).toEqual([10000, 10000, 1200])
    })
    await waitFor(() => {
      expect(queryInputs.some((q) => q.minRevision === 13)).toBe(true)
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /导入 CSV/ })).toBeNull()
    })

    // Mid-stream batch failure: batch 1 commits 10,000 (rev 21), batch 2 fails -> reports committed vs remaining
    let partialCall = 0
    appendSpy.mockImplementation(async (_id, rows) => {
      partialCall += 1
      if (partialCall === 1) return { inserted: rows.length, rowIds: [], revision: 21 }
      throw new Error('网络超时')
    })

    fireEvent.click(screen.getByRole('button', { name: /导入/ }))
    const retryDialog = within(await screen.findByRole('dialog', { name: /导入 CSV/ }))
    fireEvent.change(retryDialog.getByLabelText(/CSV 或 TSV 内容/), { target: { value: csvText } })
    fireEvent.click(retryDialog.getByRole('button', { name: /导入 21,200 行/ }))

    const errNotice = await retryDialog.findByText(/已成功提交 10,000 行，剩余 11,200 行未导入/)
    expect(errNotice.textContent).toContain('第 2/3 批导入失败')
    expect(errNotice.textContent).toContain('网络超时')
    expect(queryInputs.some((q) => q.minRevision === 21)).toBe(true)
  })

  it('splits header outside scroll viewport and performs sparse offset jump to 50% of 100,000 rows without loading intermediate pages', async () => {
    const api = makeApi()
    const totalRows = 100_000
    const makePageRows = (offset: number): TableRow[] =>
      Array.from({ length: 100 }, (_, i) => {
        const seq = offset + i + 1
        return {
          id: `row_${seq}`,
          rowSeq: seq,
          version: 1,
          cells: {
            col_title: `记录 #${seq}`,
            col_status: 'opt_done',
            col_budget: seq * 10,
            col_tags: ['opt_fe'],
          },
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-04T00:00:00Z',
        }
      })

    vi.spyOn(api, 'table').mockResolvedValue({ table: sampleTable, permissions: fullPerms })
    const queryInputs: TableQueryInput[] = []
    vi.spyOn(api, 'queryTableRows').mockImplementation(async (_id, input = {}) => {
      queryInputs.push(input)
      const offset = input.offset ?? 0
      return {
        rows: makePageRows(offset),
        nextCursor: `cursor_after_${offset + 100}`,
        hasMore: offset + 100 < totalRows,
        total: totalRows,
        totalExact: true,
        revision: 5,
        columns: baseColumns,
      }
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={sampleTable}
          permissions={fullPerms}
          availableTables={[sampleTable, customerTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('记录 #1')
    })

    // 1. Header wrapper lives OUTSIDE .data-table-viewport so vertical scrollbar only spans tbody!
    const theadWrap = container.querySelector('.data-table-thead-wrap') as HTMLDivElement
    const viewport = container.querySelector('.data-table-viewport') as HTMLDivElement
    const tbody = container.querySelector('.data-table-tbody') as HTMLDivElement
    expect(theadWrap).toBeTruthy()
    expect(viewport).toBeTruthy()
    expect(viewport.contains(theadWrap)).toBe(false)
    expect(theadWrap.nextElementSibling).toBe(viewport)

    // Horizontal scroll syncs header scrollLeft 1:1
    Object.defineProperty(viewport, 'scrollLeft', { configurable: true, writable: true, value: 180 })
    fireEvent.scroll(viewport)
    expect(theadWrap.scrollLeft).toBe(180)

    // 2. Global virtual height is immediately 100,000 * 36 = 3,600,000px (NOT dynamically grown!)
    expect(tbody.style.height).toBe('3600000px')

    // Jump scrollbar directly to 50% (Row #50,001 -> scrollTop = 50,000 * 36 = 1,800,000px)
    Object.defineProperty(viewport, 'scrollTop', { configurable: true, writable: true, value: 1_800_000 })
    fireEvent.scroll(viewport)

    // After 90ms jump debounce, only the target sparse window around page 499-500 is requested (NOT pages 1..498!)
    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('记录 #50001')
    })
    expect(queryInputs.some((q) => q.offset === 50000)).toBe(true)
    expect(queryInputs.length).toBeLessThanOrEqual(4)
  })

  it('renders inline image column thumbnails, opens Lightbox preview on click, and patches image URLs via TableImagePickerModal', async () => {
    const api = makeApi()
    const imageCol: TableColumn = {
      id: 'col_shots',
      name: '监控快照',
      type: 'image',
      ord: 6,
      unique: false,
      esSlot: 'has_1',
      config: {},
    }
    const tableWithImage: TableSummary = {
      ...sampleTable,
      columns: [...baseColumns, imageCol],
    }
    const rowsWithImages: TableRow[] = [
      {
        ...sampleRows[0],
        cells: {
          ...sampleRows[0].cells,
          col_shots: ['asset_img_alpha', 'https://cdn.example.test/chart-2.png'],
        },
      },
    ]

    vi.spyOn(api, 'table').mockResolvedValue({ table: tableWithImage, permissions: fullPerms })
    vi.spyOn(api, 'queryTableRows').mockResolvedValue({
      rows: rowsWithImages,
      nextCursor: '',
      hasMore: false,
      total: 1,
      totalExact: true,
      revision: 6,
      columns: tableWithImage.columns,
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })
    vi.spyOn(api, 'assets').mockResolvedValue({
      assets: [],
      limits: { maxAssetBytes: 10485760, maxConfigurationBytes: 1048576, maxAccountBytes: 1048576, maxAssets: 500, maxConfigurations: 200 },
    })
    const patchSpy = vi.spyOn(api, 'patchTableRows').mockResolvedValue({ updated: 1, revision: 7 })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={tableWithImage}
          permissions={fullPerms}
          availableTables={[tableWithImage, customerTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('实现虚拟滚动')
    })

    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })

    // 1. Clicking thumbnail 1 in col_shots (x = 1160 + 18 = 1178, y = 18) opens full-screen Lightbox with 1 / 2 navigation
    fireEvent.click(canvas, { clientX: 1178, clientY: 18 })
    const lightbox = await screen.findByRole('dialog', { name: /图片预览 · 监控快照/ })
    expect(within(lightbox).getByText('asset_img_alpha')).toBeTruthy()
    expect(within(lightbox).getByText(/1 \/ 2/)).toBeTruthy()
    expect(within(lightbox).getByRole('group', { name: '图片工具' })).toBeTruthy()
    expect(within(lightbox).getByAltText('监控快照 1').getAttribute('src')).toBe(resolveTableImageUrl(api.origin, 'asset_img_alpha', true))
    expect(within(lightbox).getByRole('link', { name: '原图' }).getAttribute('href')).toBe(resolveTableImageUrl(api.origin, 'asset_img_alpha', false))
    fireEvent.click(within(lightbox).getByRole('button', { name: '下一张图片' }))
    expect(within(lightbox).getByText(/2 \/ 2/)).toBeTruthy()
    expect(within(lightbox).getByAltText('监控快照 2').getAttribute('src')).toBe('https://cdn.example.test/chart-2.png')
    const pan = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
    pan.preventDefault()
    fireEvent(lightbox, pan)
    expect(within(lightbox).getByText(/2 \/ 2/)).toBeTruthy()
    fireEvent.keyDown(lightbox, { key: 'ArrowLeft' })
    expect(within(lightbox).getByText(/1 \/ 2/)).toBeTruthy()
    fireEvent.click(within(lightbox).getByRole('button', { name: '关闭图片预览' }))
    expect(screen.queryByRole('dialog', { name: /图片预览 · 监控快照/ })).toBeNull()

    // 2. Clicking cell action button on col_shots (x = 1328 - 16 = 1312, y = 18) opens TableImagePickerModal and adds an https:// image URL
    fireEvent.click(canvas, { clientX: 1312, clientY: 18 })
    const picker = await screen.findByRole('dialog', { name: /设置图片 · 监控快照/ })
    fireEvent.change(within(picker).getByLabelText('外部图片链接'), {
      target: { value: 'https://cdn.example.test/chart-3.png' },
    })
    fireEvent.click(within(picker).getByRole('button', { name: '添加链接' }))
    fireEvent.click(within(picker).getByRole('button', { name: '保存图片（3）' }))

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith('tbl_tasks', [
        {
          rowId: 'row_1',
          expectedVersion: 1,
          cells: {
            col_shots: [
              'asset_img_alpha',
              'https://cdn.example.test/chart-2.png',
              'https://cdn.example.test/chart-3.png',
            ],
          },
        },
      ])
    })
  })

  it('does not fail public table share open when browser auth session resolves mid-flight (guardIdentity: false)', async () => {
    const api = new PlatformApi('https://controller.example')
    let resolveOpenFetch!: (resp: Response) => void
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input)
      if (url.includes('/public-table-shares/tsharetok_race/open')) {
        return new Promise<Response>((resolve) => {
          resolveOpenFetch = resolve
        })
      }
      if (url.includes('/auth/me')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ user: { id: 'user_admin', name: '管理员', email: 'admin@example.test' }, csrfToken: 'csrf_1' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
      }
      if (url.includes('/public-table-shares/tsharetok_race/query')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ rows: sampleRows, nextCursor: '', hasMore: false, total: 2, totalExact: true, revision: 5, columns: baseColumns }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
      }
      return Promise.resolve(new Response(JSON.stringify({ viewers: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    })

    const raceView = render(
      <PublicTableShareView
        api={api}
        shareToken="tsharetok_race"
        onEnterWorkspace={vi.fn()}
      />,
    )

    // Simulate App bootstrap `api.me()` resolving while `/public-table-shares/.../open` is still in flight!
    await api.me()

    await act(async () => {
      resolveOpenFetch(
        new Response(
          JSON.stringify({
            table: sampleTable,
            share: {
              id: 'tshare_race',
              tableId: 'tbl_tasks',
              mode: 'public',
              contentMode: 'live',
              permission: 'read',
              permanent: true,
              unlimitedViews: true,
              maxViews: 0,
              viewCount: 1,
              createdAt: '2026-12-04T00:00:00Z',
            },
            viewToken: 'vt_race_1',
            permissions: { canWriteRows: false, canManageSchema: false, canShare: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
    })

    await waitFor(() => {
      expect(getCanvasTexts(raceView.container)).toContain('实现虚拟滚动')
    })
    expect(screen.queryByText(/账户已变化/)).toBeNull()
    expect(fetchSpy).toHaveBeenCalled()
  })

  it('persists global default row height, resizes single rows, reorders/resizes columns, and projects visible columns via selectColumns while keeping hidden-column filters active', async () => {
    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: sampleTable, permissions: fullPerms })
    const queryInputs: TableQueryInput[] = []
    vi.spyOn(api, 'queryTableRows').mockImplementation(async (_id, input = {}) => {
      queryInputs.push(input)
      return {
        rows: sampleRows,
        nextCursor: '',
        hasMore: false,
        total: 2,
        totalExact: true,
        revision: 5,
        columns: baseColumns,
      }
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })
    const updateTableSpy = vi.spyOn(api, 'updateTable').mockImplementation(async (_id, patch) => ({
      table: {
        ...sampleTable,
        ...(patch.defaultRowHeight ? { defaultRowHeight: patch.defaultRowHeight } : {}),
      },
    }))

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={sampleTable}
          permissions={fullPerms}
          availableTables={[sampleTable, customerTable]}
          currentUserId="user_layout_test"
        />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('实现虚拟滚动')
    })
    // Template A 2-bar contract: unified 52px PageHeader + 44px CommandBar (no 3rd sub-bar)
    expect(container.querySelector('.data-table-header')).not.toBeNull()
    expect(container.querySelector('.data-table-toolbar')).not.toBeNull()

    // 1. Change global default row height to 中等 (52px) -> persists via updateTable
    fireEvent.click(screen.getByRole('button', { name: /行高/ }))
    const rhDialog = await screen.findByRole('dialog', { name: '表格行高设置' })
    fireEvent.click(within(rhDialog).getByRole('button', { name: '中等' }))
    await waitFor(() => {
      expect(updateTableSpy).toHaveBeenCalledWith('tbl_tasks', { defaultRowHeight: 52 })
    })

    // 2. Drag single row #1 resize handle on Canvas (gutter bottom y = 50) from 52px + 40px = 92px -> virtual tbody height shifts from 2*52=104px to 92+52=144px!
    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })
    fireEvent.pointerDown(canvas, { button: 0, clientX: 24, clientY: 50 })
    fireEvent.pointerMove(window, { clientY: 90 })
    fireEvent.pointerUp(window)

    const tbody = container.querySelector('.data-table-tbody') as HTMLElement
    expect(tbody.style.height).toBe('144px')

    // 3. Hide 关联客户 & 客户等级 via 字段 popover, reorder 预算 up, then filter by hidden 关联客户!
    fireEvent.click(screen.getByRole('button', { name: /字段/ }))
    const colDialog = await screen.findByRole('dialog', { name: '字段显示与顺序' })
    fireEvent.click(within(colDialog).getByRole('button', { name: '隐藏列 关联客户' }))
    fireEvent.click(within(colDialog).getByRole('button', { name: '隐藏列 客户等级' }))
    fireEvent.click(within(colDialog).getByRole('button', { name: '前移列 预算' }))

    await waitFor(() => {
      expect(updateTableSpy).toHaveBeenCalledWith(
        'tbl_tasks',
        expect.objectContaining({
          columnOrder: ['col_title', 'col_budget', 'col_status', 'col_tags', 'col_rel', 'col_lookup'],
        }),
      )
    })

    // Filter by hidden column `col_rel` -> query sends BOTH filter on `col_rel` AND `selectColumns` omitting `col_rel` & `col_lookup`!
    fireEvent.click(screen.getByRole('button', { name: /筛选/ }))
    fireEvent.click(screen.getByRole('button', { name: /添加条件/ }))
    fireEvent.keyDown(screen.getByRole('combobox', { name: '条件 1 列' }), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: /关联客户/ }))
    fireEvent.keyDown(screen.getByRole('combobox', { name: '条件 1 操作符' }), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: '不为空' }))
    fireEvent.click(screen.getByRole('button', { name: '应用筛选' }))

    await waitFor(() => {
      expect(
        queryInputs.some(
          (q) =>
            Array.isArray(q.selectColumns) &&
            !q.selectColumns.includes('col_rel') &&
            !q.selectColumns.includes('col_lookup') &&
            JSON.stringify(q.filter).includes('col_rel'),
        ),
      ).toBe(true)
    })
  })

  it('auto-jumps scrollTop to the newly appended row at the bottom of a large table on + 新增行', async () => {
    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: { ...sampleTable, rowEstimate: 5000 }, permissions: fullPerms })
    const queryInputs: TableQueryInput[] = []
    vi.spyOn(api, 'queryTableRows').mockImplementation(async (_id, input = {}) => {
      queryInputs.push(input)
      const offset = input.offset ?? 0
      if (offset >= 5000) {
        return {
          rows: [
            {
              id: 'row_new_5001',
              rowSeq: 5001,
              version: 1,
              cells: { col_title: '新记录 #5001' },
              createdAt: '2026-12-04T00:00:00Z',
              updatedAt: '2026-12-04T00:00:00Z',
            },
          ],
          nextCursor: '',
          hasMore: false,
          total: 5001,
          totalExact: true,
          revision: 12,
          columns: baseColumns,
        }
      }
      return {
        rows: sampleRows,
        nextCursor: 'cur_100',
        hasMore: true,
        total: 5000,
        totalExact: true,
        revision: 11,
        columns: baseColumns,
      }
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })
    vi.spyOn(api, 'appendTableRows').mockResolvedValue({
      inserted: 1,
      rowIds: ['row_new_5001'],
      revision: 12,
    })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={{ ...sampleTable, rowEstimate: 5000 }}
          permissions={fullPerms}
          availableTables={[sampleTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('实现虚拟滚动')
    })
    const viewport = container.querySelector('.data-table-viewport') as HTMLDivElement
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })

    fireEvent.click(screen.getByRole('button', { name: /新增行/ }))

    await waitFor(() => {
      expect(queryInputs.some((q) => q.offset === 5000 && q.minRevision === 12)).toBe(true)
    })
    expect(viewport.scrollTop).toBeGreaterThan(170_000)
    expect(await screen.findByLabelText('编辑 任务名称')).toBeTruthy()
  })

  it('bounds high-fan-out relation chips in grid cells, paginates 10k outgoing links & 50k backlinks in drawer, and scopes public share asset URLs', async () => {
    expect(
      resolveTableImageUrl('https://workspace.example', 'asset_chart_1', true, {
        shareToken: 'tsharetok_demo',
        viewToken: 'vt_demo',
        visitorId: 'v_anon1234',
        rowId: 'row_1',
      }),
    ).toBe(
      'https://workspace.example/api/v1/public-table-shares/tsharetok_demo/assets/asset_chart_1?rowId=row_1&viewToken=vt_demo&visitorId=v_anon1234&preview=1',
    )

    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: sampleTable, permissions: fullPerms })
    const previewLinks = Array.from({ length: 12 }, (_, idx) => ({
      id: `row_cust_${idx + 1}`,
      tableId: 'tbl_customers',
      title: `核心商户 #${idx + 1}`,
    }))
    vi.spyOn(api, 'queryTableRows').mockResolvedValue({
      rows: [
        {
          id: 'row_mega_1',
          rowSeq: 1,
          version: 1,
          cells: {
            col_title: '双十一万笔聚合总单',
            col_rel: previewLinks,
          },
          relationCounts: { col_rel: 10000 },
          createdAt: '2026-12-04T00:00:00Z',
          updatedAt: '2026-12-04T00:00:00Z',
        },
      ],
      nextCursor: '',
      hasMore: false,
      total: 1,
      totalExact: true,
      revision: 3,
      columns: baseColumns,
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })

    const rowDetailSpy = vi.spyOn(api, 'tableRow').mockImplementation(async (_tid, _rid, _sig, opts) => {
      const off = opts?.relOffset ?? 0
      const slice = Array.from({ length: 5 }, (_, i) => ({
        id: `row_cust_${off + i + 1}`,
        tableId: 'tbl_customers',
        title: `核心商户 #${off + i + 1}`,
      }))
      return {
        row: {
          id: 'row_mega_1',
          rowSeq: 1,
          version: 1,
          cells: { col_title: '双十一万笔聚合总单', col_rel: slice },
          relationCounts: { col_rel: 10000 },
          createdAt: '2026-12-04T00:00:00Z',
          updatedAt: '2026-12-04T00:00:00Z',
        },
        backlinks: [
          {
            tableId: 'tbl_ledger',
            tableName: '千万级资金清分账本表',
            rowId: 'row_ldg_1',
            columnId: 'col_order_rel',
            title: '轧差分录 #1',
          },
        ],
        backlinkTotal: 50000,
      }
    })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={sampleTable}
          permissions={fullPerms}
          availableTables={[sampleTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('双十一万笔聚合总单')
    })
    const drawnTexts = getCanvasTexts(container)
    const merchantChips = drawnTexts.filter((t) => t.startsWith('核心商户 #'))
    expect(merchantChips.length).toBeLessThanOrEqual(2)
    expect(drawnTexts).toContain('+9,998')

    // Click gutter expand icon (x = 72 - 17 = 55, y = 18) on Canvas -> opens Row Detail Drawer!
    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })
    fireEvent.click(canvas, { clientX: 55, clientY: 18 })
    const dialog = await screen.findByRole('dialog', { name: /记录详情 · 双十一万笔聚合总单/ })
    expect(within(dialog).getByText('共 10,000 条')).toBeTruthy()
    expect(within(dialog).getByText('被引用记录（50,000）')).toBeTruthy()

    const loadMoreBtn = within(dialog).getByRole('button', { name: '加载更多（已显示 5 / 10,000）' })
    fireEvent.click(loadMoreBtn)
    await waitFor(() => {
      expect(rowDetailSpy).toHaveBeenCalledWith(sampleTable.id, 'row_mega_1', undefined, { relLimit: 100, relOffset: 5 })
    })
    expect(await within(dialog).findByRole('button', { name: '加载更多（已显示 10 / 10,000）' })).toBeTruthy()
  })

  it('animates smooth pointer column reorder, opens zero-double-box capsule select popover, and syncs live WebSocket cursors & edits', async () => {
    // 1. Pure spring & drag preview math checks
    const preview = resolvePreviewOrderForDrag(
      ['col_a', 'col_b', 'col_c'],
      ['col_a', 'col_b', 'col_c'],
      'col_b',
      540,
      { col_a: 200, col_b: 160, col_c: 160 },
      72,
      false,
    )
    expect(preview).toEqual(['col_a', 'col_c', 'col_b'])

    const step1 = stepAnimatedPositions({ col_b: 272, col_c: 432 }, { col_c: 272, col_b: 432 }, 16)
    expect(step1.moving).toBe(true)
    expect(step1.next.col_c).toBeLessThan(432)
    expect(step1.next.col_c).toBeGreaterThan(272)

    // Second-order critically-damped spring accelerates smoothly from rest without 1-frame snap and settles cleanly
    let sprPos: Record<string, number> = { col_b: 272, col_c: 432 }
    let sprVel: Record<string, number> = {}
    const sprFrame1 = stepColumnSprings(sprPos, sprVel, { col_c: 272, col_b: 432 }, 16, 'col_b')
    expect(sprFrame1.moving).toBe(true)
    expect(sprFrame1.positions.col_c).toBeLessThan(432)
    expect(sprFrame1.positions.col_c).toBeGreaterThan(395) // smooth acceleration, NOT an instant snap!
    sprPos = sprFrame1.positions
    sprVel = sprFrame1.velocities
    for (let f = 0; f < 40; f += 1) {
      const st = stepColumnSprings(sprPos, sprVel, { col_c: 272, col_b: 432 }, 16, null)
      sprPos = st.positions
      sprVel = st.velocities
    }
    expect(sprPos.col_c).toBe(272)
    expect(sprPos.col_b).toBe(432)

    const sockets = mockCollabSockets()

    const api = new PlatformApi('http://localhost:24000')
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'user_1', name: 'Owner', email: 'owner@example.test' })
    vi.spyOn(api, 'table').mockResolvedValue({ table: sampleTable, permissions: fullPerms })
    vi.spyOn(api, 'queryTableRows').mockResolvedValue({
      rows: sampleRows,
      nextCursor: '',
      hasMore: false,
      total: 2,
      totalExact: true,
      revision: 5,
      columns: baseColumns,
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })
    const patchSpy = vi.spyOn(api, 'patchTableRows').mockResolvedValue({ updated: 1, revision: 8 })
    const updateTableSpy = vi.spyOn(api, 'updateTable').mockResolvedValue({ table: sampleTable })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={sampleTable}
          permissions={fullPerms}
          availableTables={[sampleTable, customerTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('实现虚拟滚动')
    })

    const ws = sockets[0]!
    expect(ws).toBeTruthy()
    expect(ws.url).toBe('ws://localhost:24000/api/v1/tables/tbl_tasks/collab')

    // Server sends welcome + presence with a live public collaborator hovering & editing Row 1 col_budget
    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'welcome',
          selfId: 'user_1',
          revision: 5,
          schemaVersion: 2,
          viewers: [
            { id: 'user_1', name: 'Owner', permission: 'write', seenAt: '2026-12-04T06:00:00Z' },
            {
              id: 'public:v_writer99',
              name: '外部写作者',
              permission: 'write',
              isPublic: true,
              focusRowId: 'row_1',
              focusColId: 'col_budget',
              editing: true,
              viewportFirstRow: 0,
              cursor: { rowId: 'row_1', rowIndex: 0, colId: 'col_budget', relX: 0.5, relY: 0.5 },
              seenAt: '2026-12-04T06:00:00Z',
            },
          ],
        }),
      })
    })

    const overlay = container.querySelector<HTMLCanvasElement>('.data-table-canvas-overlay')!
    await waitFor(() => expect(canvasRecords.get(overlay)?.texts).toContain('外部写作者 · 编辑中'))

    // Presence popover shows single-row header "正在查看 2 人" (no middle dot) + inline concise "展示位置" switch!
    fireEvent.click(screen.getByRole('button', { name: '在线协作者（2 人）' }))
    const presenceDialog = await screen.findByRole('dialog', { name: '在线协作者列表' })
    expect(within(presenceDialog).getByText('正在查看 2 人')).toBeTruthy()
    expect(presenceDialog.textContent).not.toContain('在线查看 ·')
    const headRow = presenceDialog.querySelector('.session-presence-popover-head') as HTMLElement
    expect(within(headRow).getByRole('switch', { name: '展示位置' })).toBeTruthy()
    fireEvent.keyDown(presenceDialog, { key: 'Escape' })

    // Toolbar popovers dismiss cleanly on Escape!
    fireEvent.click(screen.getByRole('button', { name: /行高/ }))
    expect(await screen.findByRole('dialog', { name: '表格行高设置' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '表格行高设置' })).toBeNull()

    // Collaborator commits a live edit -> mutated WS frame updates Canvas cell text in <10ms!
    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'mutated',
          kind: 'rows_patch',
          revision: 6,
          schemaVersion: 2,
          rowEstimate: 2,
          actorId: 'public:v_writer99',
          rowIds: ['row_1'],
          colIds: ['col_title'],
          scalarPatches: [
            { rowId: 'row_1', version: 2, cells: { col_title: '外部实时同步标题' } },
          ],
        }),
      })
    })

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('外部实时同步标题')
    })

    // Double-click single_select cell (col_status at x = 350, y = 18) -> opens capsule listbox (NO native <select>!)
    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })
    fireEvent.doubleClick(canvas, { clientX: 350, clientY: 18 })
    const listbox = await screen.findByRole('listbox', { name: '编辑 状态' })
    expect(container.querySelector('select.data-table-cell-input')).toBeNull()
    fireEvent.click(within(listbox).getByRole('option', { name: '待办' }))

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith('tbl_tasks', [
        { rowId: 'row_1', expectedVersion: 2, cells: { col_status: 'opt_todo' } },
      ])
    })

    // Smooth pointer-drag column header '状态' across '预算' (+110px right, before '标签' midpoint) -> renders drop slot, pushes '预算' left from 452 without 1-frame snap, and commits reordered columnOrder!
    const statusHeader = screen.getByRole('columnheader', { name: /状态/ })
    const budgetHeader = screen.getByRole('columnheader', { name: /预算/ })
    fireEvent.pointerDown(statusHeader, { button: 0, clientX: 350 })
    fireEvent.pointerMove(window, { clientX: 465 })
    expect(statusHeader.classList.contains('is-col-dragging')).toBe(true)
    expect(container.querySelector('.data-table-th-drop-slot')).toBeTruthy()
    expect(budgetHeader.classList.contains('is-col-shifting')).toBe(true)
    fireEvent.pointerUp(window)

    await waitFor(() => {
      expect(updateTableSpy).toHaveBeenCalledWith(
        'tbl_tasks',
        expect.objectContaining({
          columnOrder: ['col_title', 'col_budget', 'col_status', 'col_tags', 'col_rel', 'col_lookup'],
        }),
      )
    })
  })

  it('updates remote positions on the overlay while throttling presence details and stops after motion', async () => {
    const style = vi.spyOn(window, 'getComputedStyle')
    const { container, sockets } = mockCollabTable()
    await waitFor(() => expect(getCanvasTexts(container)).toContain('实现虚拟滚动'))
    const grid = container.querySelector<HTMLCanvasElement>('.data-table-canvas-surface')!
    const overlay = container.querySelector<HTMLCanvasElement>('.data-table-canvas-overlay')!
    const gridRecord = canvasRecords.get(grid)!
    const overlayRecord = canvasRecords.get(overlay)!
    const themeReads = () => style.mock.calls.filter(([element]) => element.matches('.data-table-grid-frame')).length
    expect(themeReads()).toBe(1)
    expect([overlay.width, overlay.height]).toEqual([grid.width, grid.height])

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    const peer = {
      id: 'user_2', name: 'Alice', focusRowId: 'row_1', focusColId: 'col_budget',
      cursor: { rowIndex: 0, colId: 'col_budget', relX: 0.3, relY: 0.5 },
      seenAt: '2026-12-04T06:00:00Z',
    }
    act(() => sockets[0].receive({ type: 'welcome', viewers: [peer] }))
    fireEvent.click(screen.getByRole('button', { name: /在线协作者/ }))
    const presence = screen.getByRole('dialog', { name: '在线协作者列表' })
    expect(within(presence).getByText(/正在查看：第 1 行/)).toBeTruthy()
    const gridPaints = gridRecord.paints

    act(() => {
      sockets[0].receive({ type: 'presence', viewers: [{
        ...peer, focusRowId: 'row_2', editing: true,
        cursor: { ...peer.cursor, rowIndex: 1, relX: 0.8 },
      }] })
      vi.advanceTimersToNextFrame()
      expect(overlayRecord.texts).toContain('Alice · 编辑中')
      expect(overlayRecord.strokeRects.length).toBeGreaterThan(0)
    })
    expect(within(presence).getByText(/正在查看：第 1 行/)).toBeTruthy()
    act(() => vi.advanceTimersByTime(180))
    expect(within(presence).getByText(/正在编辑：第 2 行/)).toBeTruthy()
    const settledClears = overlayRecord.clears
    act(() => vi.advanceTimersByTime(180))
    expect(overlayRecord.clears).toBe(settledClears)

    act(() => sockets[0].receive({ type: 'presence', viewers: [{ ...peer, id: 'user_3', name: 'Bob' }] }))
    expect(within(presence).getByText('Bob')).toBeTruthy()
    act(() => {
      vi.advanceTimersToNextFrame()
      expect(overlayRecord.texts).toContain('Bob')
      sockets[0].receive({ type: 'presence', viewers: [] })
      vi.advanceTimersToNextFrame()
    })
    expect(overlayRecord.texts).toEqual([])
    expect(gridRecord.paints).toBe(gridPaints)
    expect(themeReads()).toBe(1)

    const root = document.documentElement
    const wasDark = root.classList.contains('dark')
    try {
      await act(async () => { root.classList.toggle('dark', !wasDark) })
      expect(themeReads()).toBe(2)
      expect(gridRecord.paints).toBe(gridPaints + 1)
    } finally {
      await act(async () => { root.classList.toggle('dark', wasDark) })
    }
  })

  it('applies complete scalar patches to the grid and drawer without a query and ignores older row versions', async () => {
    const { api, container, query, sockets } = mockCollabTable()
    const detail = vi.spyOn(api, 'tableRow').mockResolvedValue({ row: sampleRows[0], backlinks: [] })
    await waitFor(() => expect(getCanvasTexts(container)).toContain('实现虚拟滚动'))
    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })
    fireEvent.contextMenu(canvas, { clientX: 160, clientY: 18 })
    fireEvent.click(screen.getByRole('menuitem', { name: '展开记录详情' }))
    const drawer = await screen.findByRole('dialog', { name: '记录详情 · 实现虚拟滚动' })
    expect(detail).toHaveBeenCalledTimes(1)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ws = sockets[0]
    const patch = (rowId: string, version: number, revision: number, title: string) => ws.receive({
      type: 'mutated',
      kind: 'rows_patch',
      actorId: 'user_2',
      schemaVersion: sampleTable.schemaVersion,
      revision,
      rowEstimate: 2,
      rowIds: [rowId],
      colIds: ['col_title'],
      scalarPatches: [{ rowId, version, cells: { col_title: title } }],
    })
    act(() => patch('row_1', 3, 7, '协作者的最新标题'))
    expect(getCanvasTexts(container)).toContain('协作者的最新标题')
    expect(within(drawer).getByDisplayValue('协作者的最新标题')).toBeTruthy()
    expect(within(drawer).getByText(/版本 v3/)).toBeTruthy()

    await act(async () => {
      patch('row_1', 2, 6, '过期标题')
      patch('row_offscreen', 2, 8, '屏幕外标题')
      ws.receive({ type: 'welcome', revision: 8 })
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(getCanvasTexts(container)).toContain('协作者的最新标题')
    expect(getCanvasTexts(container)).not.toContain('过期标题')
    expect(within(drawer).getByDisplayValue('协作者的最新标题')).toBeTruthy()
    expect(query).toHaveBeenCalledTimes(1)
    expect(detail).toHaveBeenCalledTimes(1)
  })

  it.each(['filter', 'sort', 'search'])('only re-queries when a scalar patch affects the active %s', async (mode) => {
    const { container, query, sockets } = mockCollabTable()
    await waitFor(() => expect(getCanvasTexts(container)).toContain('实现虚拟滚动'))
    if (mode === 'filter') {
      fireEvent.click(screen.getByRole('button', { name: /筛选/ }))
      fireEvent.click(screen.getByRole('button', { name: /添加条件/ }))
      fireEvent.keyDown(screen.getByRole('combobox', { name: '条件 1 列' }), { key: 'ArrowDown' })
      fireEvent.click(await screen.findByRole('option', { name: '预算' }))
      fireEvent.keyDown(screen.getByRole('combobox', { name: '条件 1 操作符' }), { key: 'ArrowDown' })
      fireEvent.click(await screen.findByRole('option', { name: '大于' }))
      fireEvent.change(screen.getByLabelText('条件 1 值'), { target: { value: '5000' } })
      fireEvent.click(screen.getByRole('button', { name: '应用筛选' }))
    } else if (mode === 'sort') {
      fireEvent.click(screen.getByRole('button', { name: /排序/ }))
      fireEvent.click(screen.getByRole('button', { name: /添加排序/ }))
      fireEvent.keyDown(screen.getByRole('combobox', { name: '排序 1 列' }), { key: 'ArrowDown' })
      fireEvent.click(await screen.findByRole('option', { name: '预算' }))
      fireEvent.click(screen.getByRole('button', { name: '应用排序' }))
    } else {
      fireEvent.change(screen.getByLabelText('快速搜索主列'), { target: { value: '虚拟滚动' } })
    }
    const queryConstraint = mode === 'sort'
      ? { sort: [{ columnId: 'col_budget', direction: 'asc' }] }
      : { filter: expect.objectContaining({ columnId: mode === 'search' ? 'col_title' : 'col_budget' }) }
    await waitFor(() => expect(query.mock.lastCall?.[1]).toMatchObject(queryConstraint))
    await waitFor(() => expect(getCanvasTexts(container)).toContain('实现虚拟滚动'))
    const queryCount = query.mock.calls.length
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const receive = (revision: number, cells: Record<string, unknown>) => sockets[0].receive({
      type: 'mutated',
      kind: 'rows_patch',
      schemaVersion: sampleTable.schemaVersion,
      revision,
      rowEstimate: 2,
      rowIds: ['row_1'],
      colIds: Object.keys(cells),
      scalarPatches: [{ rowId: 'row_1', version: revision - 4, cells }],
    })
    await act(async () => {
      receive(6, { col_status: 'opt_todo' })
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(query).toHaveBeenCalledTimes(queryCount)

    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    await act(async () => {
      receive(7, mode === 'search' ? { col_title: '离开搜索结果' } : { col_budget: 100 })
      await vi.advanceTimersByTimeAsync(398)
    })
    expect(query).toHaveBeenCalledTimes(queryCount)
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(query).toHaveBeenCalledTimes(queryCount + 1)
    expect(query).toHaveBeenLastCalledWith('tbl_tasks', expect.objectContaining({
      minRevision: 7,
      ...queryConstraint,
    }), expect.any(AbortSignal))
  })

  it('reconciles a higher welcome revision after reconnecting', async () => {
    const { container, query, sockets } = mockCollabTable()
    act(() => sockets[0].receive({ type: 'welcome', revision: 8, viewers: [] }))
    await waitFor(() => expect(getCanvasTexts(container)).toContain('实现虚拟滚动'))
    expect(query).toHaveBeenCalledTimes(1)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => {
      sockets[0].close()
      await vi.advanceTimersByTimeAsync(600)
    })
    expect(sockets).toHaveLength(2)
    act(() => sockets[1].receive({ type: 'welcome', revision: 5, viewers: [] }))
    expect(query).toHaveBeenCalledTimes(1)

    let resolveReconciliation!: (page: typeof sampleQueryPage) => void
    query.mockImplementationOnce(() => new Promise((resolve) => {
      resolveReconciliation = resolve
    }))
    act(() => sockets[1].receive({ type: 'welcome', revision: 9, viewers: [] }))
    expect(query).toHaveBeenCalledTimes(2)
    expect(query).toHaveBeenLastCalledWith('tbl_tasks', expect.objectContaining({ minRevision: 9 }), expect.any(AbortSignal))

    act(() => sockets[1].receive({
      type: 'mutated',
      kind: 'rows_patch',
      revision: 10,
      schemaVersion: sampleTable.schemaVersion,
      rowEstimate: 2,
      rowIds: ['row_2'],
      colIds: ['col_title'],
      scalarPatches: [{ rowId: 'row_2', version: 2, cells: { col_title: '对账期间修改' } }],
    }))
    await act(async () => resolveReconciliation({
      ...sampleQueryPage,
      revision: 9,
      rows: [{ ...sampleRows[0], version: 2, cells: { ...sampleRows[0].cells, col_title: '断线期间修改' } }, sampleRows[1]],
    }))
    expect(query).toHaveBeenCalledTimes(2)
    expect(getCanvasTexts(container)).toEqual(expect.arrayContaining(['断线期间修改', '对账期间修改']))
  })

  it.each(['success', 'conflict', 'remote edit'])('coalesces queued Canvas edits through a %s', async (outcome) => {
    const firstSucceeds = outcome !== 'conflict'
    const sockets = mockCollabSockets()
    const api = makeApi()
    const queryResponse = {
      rows: sampleRows,
      nextCursor: '',
      hasMore: false,
      total: 2,
      totalExact: true,
      revision: 5,
      columns: baseColumns,
    }
    const nextVersion = outcome === 'remote edit' ? 3 : firstSucceeds ? 2 : 1
    const querySpy = vi.spyOn(api, 'queryTableRows').mockResolvedValueOnce(queryResponse).mockResolvedValue({
      ...queryResponse,
      revision: 7,
      rows: [
        { ...sampleRows[0], version: nextVersion + 1, cells: { ...sampleRows[0].cells, col_title: '最新标题', col_status: 'opt_todo' } },
        { ...sampleRows[1], version: 2, cells: { ...sampleRows[1].cells, col_title: '第二行新标题' } },
      ],
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })
    type PatchResult = Awaited<ReturnType<PlatformApi['patchTableRows']>>
    let resolveFirst!: (result: PatchResult) => void
    let rejectFirst!: (reason: Error) => void
    let resolveFollowUp!: (result: PatchResult) => void
    const patchSpy = vi.spyOn(api, 'patchTableRows')
      .mockImplementationOnce(() => new Promise((resolve, reject) => {
        resolveFirst = resolve
        rejectFirst = reject
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFollowUp = resolve
      }))

    const { container } = render(
      <ToastProvider>
        <DataTableView api={api} table={sampleTable} permissions={fullPerms} availableTables={[sampleTable]} currentUserId="coalescing-editor" />
      </ToastProvider>,
    )
    await waitFor(() => expect(getCanvasTexts(container)).toContain('实现虚拟滚动'))
    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })
    const commitTitle = (y: number, value: string) => {
      fireEvent.doubleClick(canvas, { clientX: 160, clientY: y })
      const input = screen.getByLabelText('编辑 任务名称')
      fireEvent.change(input, { target: { value } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    commitTitle(18, '首批标题')
    expect(patchSpy).toHaveBeenNthCalledWith(1, 'tbl_tasks', [
      { rowId: 'row_1', expectedVersion: 1, cells: { col_title: '首批标题' } },
    ])
    expect(getCanvasTexts(container)).toContain('首批标题')

    fireEvent.doubleClick(canvas, { clientX: 350, clientY: 18 })
    fireEvent.click(within(screen.getByRole('listbox', { name: '编辑 状态' })).getByRole('option', { name: '待办' }))
    commitTitle(54, '第二行新标题')
    if (outcome === 'remote edit') {
      act(() => sockets[0].receive({
        type: 'mutated',
        kind: 'rows_patch',
        revision: 7,
        schemaVersion: sampleTable.schemaVersion,
        rowEstimate: 2,
        actorId: 'user_2',
        rowIds: ['row_1'],
        colIds: ['col_budget'],
        scalarPatches: [{ rowId: 'row_1', version: 3, cells: { col_budget: 14000 } }],
      }))
    }
    commitTitle(18, '最新标题')
    expect(patchSpy).toHaveBeenCalledTimes(1)
    expect(getCanvasTexts(container)).toEqual(expect.arrayContaining(['待办', '第二行新标题', '最新标题']))
    expect(container.querySelector('[data-saving-count="3"]')).toBeTruthy()

    await act(async () => {
      if (firstSucceeds) resolveFirst({ updated: 1, revision: 6 })
      else rejectFirst(new ApiError('首批保存失败', 409, 'ROW_CHANGED'))
    })
    expect(patchSpy).toHaveBeenCalledTimes(2)
    expect(patchSpy).toHaveBeenNthCalledWith(2, 'tbl_tasks', [
      { rowId: 'row_1', expectedVersion: nextVersion, cells: { col_status: 'opt_todo', col_title: '最新标题' } },
      { rowId: 'row_2', expectedVersion: 1, cells: { col_title: '第二行新标题' } },
    ])
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-saving-count="3"]')).toBeTruthy()
    expect(getCanvasTexts(container)).toContain('最新标题')
    if (!firstSucceeds) expect(screen.getByText('首批保存失败')).toBeTruthy()

    await act(async () => resolveFollowUp({ updated: 2, revision: outcome === 'remote edit' ? 8 : 7 }))
    expect(querySpy).toHaveBeenCalledTimes(firstSucceeds ? 1 : 2)
    if (!firstSucceeds) {
      expect(querySpy).toHaveBeenLastCalledWith('tbl_tasks', expect.objectContaining({ minRevision: 7 }), expect.any(AbortSignal))
    }
    expect(screen.queryByText('正在保存修改…')).toBeNull()
    expect(container.querySelector('[data-saving-count]')).toBeNull()
    expect(getCanvasTexts(container)).toEqual(expect.arrayContaining(['待办', '第二行新标题', '最新标题']))
  })

  it('reloads authoritative rows after a conflict even when no patch succeeded', async () => {
    const { api, container, query } = mockCollabTable()
    vi.spyOn(api, 'patchTableRows').mockRejectedValue(new ApiError('记录已被其他人修改', 409, 'ROW_CHANGED'))
    await waitFor(() => expect(getCanvasTexts(container)).toContain('实现虚拟滚动'))
    query.mockResolvedValue({
      ...sampleQueryPage,
      revision: 6,
      rows: [{ ...sampleRows[0], version: 2, cells: { ...sampleRows[0].cells, col_title: '服务端最新标题' } }, sampleRows[1]],
    })
    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })
    fireEvent.doubleClick(canvas, { clientX: 160, clientY: 18 })
    const input = screen.getByLabelText('编辑 任务名称')
    fireEvent.change(input, { target: { value: '冲突的编辑' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(getCanvasTexts(container)).toContain('服务端最新标题'))
    expect(query).toHaveBeenCalledTimes(2)
    expect(query).toHaveBeenLastCalledWith('tbl_tasks', expect.objectContaining({ minRevision: 5 }), expect.any(AbortSignal))
    expect(screen.getByText('记录已被其他人修改')).toBeTruthy()
  })

  it('supports Canvas column-divider resizing with continuous rail, custom right-click context menus, and optimistic cell saving state', async () => {
    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: sampleTable, permissions: fullPerms })
    vi.spyOn(api, 'queryTableRows').mockResolvedValue({
      rows: sampleRows,
      nextCursor: '',
      hasMore: false,
      total: 2,
      totalExact: true,
      revision: 5,
      columns: baseColumns,
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })

    // Deferred patch resolver so we can assert the in-flight optimistic value + saving spinner/status!
    let resolvePatch!: (val: { updated: number; revision: number }) => void
    vi.spyOn(api, 'patchTableRows').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePatch = resolve
        }),
    )
    const updateTableSpy = vi.spyOn(api, 'updateTable').mockResolvedValue({ table: sampleTable })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={sampleTable}
          permissions={fullPerms}
          availableTables={[sampleTable, customerTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('实现虚拟滚动')
    })

    const canvas = container.querySelector('canvas.data-table-canvas-surface') as HTMLCanvasElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1400, bottom: 540, width: 1400, height: 540, toJSON: () => ({}),
    })

    // 1. Hovering & dragging directly on the Canvas column divider (x = 72 + 230 = 302, y = 24) lights up the continuous rail and resizes col_title!
    fireEvent.pointerMove(canvas, { clientX: 302, clientY: 24 })
    expect(container.querySelector('.data-table-col-resize-rail')).toBeTruthy()
    expect(canvas.style.cursor).toBe('col-resize')

    fireEvent.pointerDown(canvas, { button: 0, clientX: 302, clientY: 24 })
    fireEvent.pointerMove(window, { clientX: 362 })
    fireEvent.pointerUp(window)
    await waitFor(() => {
      expect(updateTableSpy).toHaveBeenCalledWith('tbl_tasks', { columnWidths: { col_title: 290 } })
    })

    // 2. Right-clicking a column header suppresses native menu and opens custom column context menu
    const statusHeader = screen.getByRole('columnheader', { name: /状态/ })
    const headerCtxEv = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 50 })
    statusHeader.dispatchEvent(headerCtxEv)
    expect(headerCtxEv.defaultPrevented).toBe(true)
    const colCtxMenu = await screen.findByRole('menu', { name: '列 · 状态 快捷菜单' })
    expect(within(colCtxMenu).getByRole('menuitem', { name: '按此列升序' })).toBeTruthy()
    fireEvent.keyDown(colCtxMenu, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: '列 · 状态 快捷菜单' })).toBeNull()

    // 3. Right-clicking a Canvas cell opens custom cell context menu -> click "编辑「任务名称」" -> submit -> shows optimistic value + saving state until patch resolves!
    const cellCtxEv = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 160, clientY: 18 })
    canvas.dispatchEvent(cellCtxEv)
    expect(cellCtxEv.defaultPrevented).toBe(true)
    const cellCtxMenu = await screen.findByRole('menu', { name: '第 1 行 · 任务名称 快捷菜单' })
    fireEvent.click(within(cellCtxMenu).getByRole('menuitem', { name: /编辑「任务名称」/ }))

    const editInput = await screen.findByLabelText('编辑 任务名称')
    fireEvent.change(editInput, { target: { value: '乐观保存中的新标题' } })
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    fireEvent.keyDown(editInput, { key: 'Enter' })

    // Immediately while patchTableRows is still pending: Canvas ALREADY displays "乐观保存中的新标题" (never reverts!) AND shows "正在保存修改…"!
    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('乐观保存中的新标题')
      expect(screen.getByText('正在保存修改…')).toBeTruthy()
    })
    const gridRecord = canvasRecords.get(canvas)!
    const overlay = container.querySelector<HTMLCanvasElement>('.data-table-canvas-overlay')!
    const overlayRecord = canvasRecords.get(overlay)!
    const pendingPaints = gridRecord.paints
    const pendingClears = overlayRecord.clears
    act(() => vi.advanceTimersByTime(64))
    expect(overlayRecord.clears).toBeGreaterThan(pendingClears)
    expect(overlayRecord.strokeRects.length).toBeGreaterThan(0)
    expect(gridRecord.paints).toBe(pendingPaints)

    // Once backend confirms the patch, the saving indicator clears cleanly!
    await act(async () => {
      resolvePatch({ updated: 1, revision: 9 })
    })
    await waitFor(() => {
      expect(screen.queryByText('正在保存修改…')).toBeNull()
    })
    const confirmedPaints = gridRecord.paints
    act(() => vi.advanceTimersToNextFrame())
    expect(overlayRecord.texts).toContain('乐观保存中的新标题')
    act(() => vi.advanceTimersByTime(600))
    expect(overlayRecord.texts).not.toContain('乐观保存中的新标题')
    const idleClears = overlayRecord.clears
    act(() => vi.advanceTimersByTime(100))
    expect(overlayRecord.clears).toBe(idleClears)
    expect(gridRecord.paints).toBe(confirmedPaints)
  })

  it('keeps deep-scroll scaled viewport row anchor stationary across cell save completion and multi-page reload', async () => {
    const tenMTable: TableSummary = { ...sampleTable, rowEstimate: 10_000_000 }
    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: tenMTable, permissions: fullPerms })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })

    const queriedOffsets: number[] = []
    vi.spyOn(api, 'queryTableRows').mockImplementation(async (_id, input = {}) => {
      const off = input.offset ?? 0
      queriedOffsets.push(off)
      const rows: TableRow[] = Array.from({ length: 100 }, (_, i) => ({
        id: `row_${off + i + 1}`,
        rowSeq: off + i + 1,
        version: 1,
        cells: { col_title: `深层记录_${off + i + 1}`, col_status: 'opt_todo', col_done: false },
        createdAt: '2026-12-03T10:00:00Z',
        updatedAt: '2026-12-03T10:00:00Z',
      }))
      return {
        rows,
        nextCursor: `cur_${off + 100}`,
        hasMore: true,
        total: 10_000_000,
        totalExact: true,
        revision: Math.max(10, input.minRevision ?? 10),
        columns: baseColumns,
      }
    })

    let resolvePatch!: (val: { updated: number; revision: number }) => void
    vi.spyOn(api, 'patchTableRows').mockImplementation(
      () => new Promise((r) => { resolvePatch = r }),
    )

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={tenMTable}
          permissions={fullPerms}
          availableTables={[tenMTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => expect(queriedOffsets).toContain(0))

    const viewport = container.querySelector<HTMLDivElement>('.data-table-viewport')!
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 960 })
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 540 })

    // Scroll deep to ~75% of 16,000,000px scaled height (~row 7,500,000, straddling page boundary)
    await act(async () => {
      viewport.scrollTop = 12_000_000
      fireEvent.scroll(viewport)
    })

    await waitFor(() => {
      expect(queriedOffsets.some((o) => o >= 7_499_000)).toBe(true)
    })

    const footerRangeBefore = container.querySelector('.data-table-footer-meta')?.textContent ?? ''
    const matchBefore = footerRangeBefore.match(/当前第\s*([\d,]+)/)
    expect(matchBefore).toBeTruthy()
    const firstRowBefore = matchBefore![1]

    // Trigger non-canonical / reload-inducing save or optimistic save at deep row
    const canvas = container.querySelector<HTMLCanvasElement>('.data-table-canvas-surface')!
    const cellCtxEv = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 160, clientY: 50 })
    canvas.dispatchEvent(cellCtxEv)
    const menu = await screen.findByRole('menu')
    fireEvent.click(within(menu).getByRole('menuitem', { name: /编辑「任务名称」/ }))

    const editInput = await screen.findByLabelText('编辑 任务名称')
    fireEvent.change(editInput, { target: { value: '' } })
    fireEvent.keyDown(editInput, { key: 'Enter' })

    await waitFor(() => expect(screen.getByText('正在保存修改…')).toBeTruthy())
    expect(container.querySelector('.data-table-footer-meta')?.textContent).toContain(`当前第 ${firstRowBefore}`)

    // Complete save -> saving pill unmounts -> row anchor remains 100% unchanged!
    await act(async () => {
      resolvePatch({ updated: 1, revision: 15 })
    })
    await waitFor(() => expect(screen.queryByText('正在保存修改…')).toBeNull())
    expect(container.querySelector('.data-table-footer-meta')?.textContent).toContain(`当前第 ${firstRowBefore}`)
  })

  it('anchors bottom-scrolled viewport without skeleton flicker when rows_append batches arrive on a >444k scaled table', async () => {
    const sockets = mockCollabSockets()
    const api = makeApi()
    let currentTotal = 670_000
    const makeRowsAt = (offset: number): TableRow[] =>
      Array.from({ length: 100 }, (_, i) => ({
        id: `row_${offset + i + 1}`,
        rowSeq: offset + i + 1,
        version: 1,
        cells: { col_title: `压测记录 #${offset + i + 1}`, col_status: 'opt_done', col_budget: i },
        createdAt: '2026-12-05T00:00:00Z',
        updatedAt: '2026-12-05T00:00:00Z',
      }))

    const querySpy = vi.spyOn(api, 'queryTableRows').mockImplementation(async (_id, input = {}) => {
      const offset = input.offset ?? 0
      return {
        rows: makeRowsAt(offset),
        nextCursor: '',
        hasMore: offset + 100 < currentTotal,
        total: currentTotal,
        totalExact: true,
        revision: Math.max(10, input.minRevision ?? 10),
        columns: baseColumns,
      }
    })
    vi.spyOn(api, 'table').mockResolvedValue({ table: { ...sampleTable, rowEstimate: currentTotal }, permissions: fullPerms })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={{ ...sampleTable, rowEstimate: currentTotal }}
          permissions={fullPerms}
          availableTables={[sampleTable]}
          currentUserId="user_1"
        />
      </ToastProvider>,
    )

    await waitFor(() => expect(getCanvasTexts(container)).toContain('压测记录 #1'))

    // Drag scrollbar all the way to maxScrollTop (16,000,000 - 540 = 15,999,460)
    const viewport = container.querySelector('.data-table-viewport') as HTMLDivElement
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 540 })
    const maxScrollTop = 16_000_000 - 540
    viewport.scrollTop = maxScrollTop
    fireEvent.scroll(viewport)

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('压测记录 #670000')
    })
    const queriesBeforeAppend = querySpy.mock.calls.length

    // Now simulate a 5,000-row import batch arriving via WebSocket (`rows_append`, rowEstimate = 675,000)
    currentTotal = 675_000
    act(() => {
      sockets[0].receive({
        type: 'mutated',
        kind: 'rows_append',
        revision: 11,
        schemaVersion: sampleTable.schemaVersion,
        rowEstimate: 675_000,
        actorId: 'user_importer',
      })
    })

    // Immediately on the very same synchronous render frame:
    // 1. Existing bottom rows stay continuously painted on the Canvas (zero skeleton flash!)
    expect(getCanvasTexts(container)).toContain('压测记录 #670000')
    // 2. Total count updates to 675,000 while scrollTop scales down slightly to anchor firstRowFloat
    expect(container.querySelector('.data-table-footer-meta')?.textContent).toContain('675,000')
    expect(viewport.scrollTop).toBeLessThan(maxScrollTop)
    // 3. Zero destructive full-cache eviction / redundant queries fired for already-full pages!
    expect(querySpy.mock.calls.length).toBe(queriesBeforeAppend)
  })

  it('switches between table and fixed-height gallery view, supports dual-image compare, lightbox, row drawer, and persists view prefs', async () => {
    const galleryCols: TableColumn[] = [
      { id: 'col_name', name: '页面名称', type: 'primary_text', ord: 0, unique: false, esSlot: 'txt_0', config: {} },
      {
        id: 'col_status',
        name: '视觉结论',
        type: 'single_select',
        ord: 1,
        unique: false,
        esSlot: 'kw_1',
        config: {
          options: [
            { id: 'opt_ok', label: '基准已建立', color: 'green' },
            { id: 'opt_err', label: '页面异常', color: 'red' },
          ],
        },
      },
      { id: 'col_base', name: '基准截图', type: 'image', ord: 2, unique: false, config: {} },
      { id: 'col_latest', name: '最新巡检截图', type: 'image', ord: 3, unique: false, config: {} },
      { id: 'col_note', name: '视觉变动说明', type: 'text', ord: 4, unique: false, esSlot: 'txt_1', config: {} },
    ]
    const galleryTable: TableSummary = {
      ...sampleTable,
      id: 'tbl_visual_gallery',
      name: '界面视觉基准库',
      primaryColId: 'col_name',
      columns: galleryCols,
      rowEstimate: 2,
    }
    const galleryRows: TableRow[] = [
      {
        id: 'row_vis_1',
        rowSeq: 1,
        version: 1,
        cells: {
          col_name: '时尚首页',
          col_status: 'opt_ok',
          col_base: ['asset_base_1'],
          col_latest: ['asset_latest_1'],
          col_note: '首屏 6 张卡片布局完整',
        },
        createdAt: '2026-12-09T03:00:00Z',
        updatedAt: '2026-12-09T03:00:00Z',
      },
      {
        id: 'row_vis_2',
        rowSeq: 2,
        version: 1,
        cells: {
          col_name: '灵感画廊',
          col_status: 'opt_err',
          col_base: ['asset_base_2'],
          col_latest: [],
          col_note: '封面图片未加载',
        },
        createdAt: '2026-12-09T03:05:00Z',
        updatedAt: '2026-12-09T03:05:00Z',
      },
    ]

    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: galleryTable, permissions: fullPerms })
    vi.spyOn(api, 'queryTableRows').mockResolvedValue({
      rows: galleryRows,
      nextCursor: '',
      hasMore: false,
      total: 2,
      totalExact: true,
      revision: 3,
      columns: galleryCols,
    })
    const rowDetailSpy = vi.spyOn(api, 'tableRow').mockResolvedValue({
      row: galleryRows[0],
      backlinks: [],
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })

    const { container, unmount } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={galleryTable}
          permissions={fullPerms}
          availableTables={[galleryTable]}
          currentUserId="user_gallery_test"
        />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(getCanvasTexts(container)).toContain('时尚首页')
    })

    // Switch to Gallery View (画册)
    fireEvent.click(screen.getByRole('button', { name: '画册' }))
    expect(await screen.findByText('首屏 6 张卡片布局完整')).toBeTruthy()
    expect(screen.getByText('基准已建立')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /行高/ })).toBeNull()
    expect(container.querySelector('.data-table-gallery-bar')).toBeNull()
    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(screen.getByRole('combobox', { name: '画册封面图片列' })).toBeTruthy()
    expect(container.querySelectorAll('.data-table-gallery-card')).toHaveLength(2)

    // Enable dual-image side-by-side compare mode (双图对比)
    fireEvent.click(screen.getByRole('button', { name: '双图对比' }))
    expect(container.querySelectorAll('.data-table-gallery-compare-split')).toHaveLength(2)
    expect(screen.getByText('最新巡检截图 · 暂无图片')).toBeTruthy()

    // Click image to open fullscreen lightbox
    const zoomBtns = screen.getAllByRole('button', { name: '放大查看 基准截图' })
    fireEvent.click(zoomBtns[0])
    expect(await screen.findByRole('dialog', { name: '图片预览 · 基准截图' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭图片预览' }))

    // Change card size to 大 & fit mode to 适应
    fireEvent.click(screen.getByRole('button', { name: '大' }))
    fireEvent.click(screen.getByRole('button', { name: '图片显示方式：铺满' }))
    expect(container.querySelector('.data-table-gallery-grid.is-lg')).not.toBeNull()
    expect(container.querySelector('.data-table-gallery-img.is-contain')).not.toBeNull()

    // Click card body to open row detail drawer
    fireEvent.click(screen.getByRole('button', { name: '查看详情 · 时尚首页' }))
    await waitFor(() => {
      expect(rowDetailSpy).toHaveBeenCalled()
    })

    // Remount and verify gallery view mode, compare mode, size & fit persisted in localStorage
    unmount()
    const remounted = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={galleryTable}
          permissions={fullPerms}
          availableTables={[galleryTable]}
          currentUserId="user_gallery_test"
        />
      </ToastProvider>,
    )
    expect(await remounted.findByText('首屏 6 张卡片布局完整')).toBeTruthy()
    expect(remounted.container.querySelector('.data-table-gallery-grid.is-lg.is-compare')).not.toBeNull()
    expect(remounted.container.querySelector('.data-table-gallery-img.is-contain')).not.toBeNull()
  })

  it('resolves generic fallback title without duplication when primary_text is empty and degrades cleanly without image columns', async () => {
    const genericCols: TableColumn[] = [
      { id: 'c_auto', name: '名称', type: 'primary_text', ord: 0, unique: false, config: {} },
      { id: 'c_label', name: '项目条目', type: 'text', ord: 1, unique: false, config: {} },
      { id: 'c_owner', name: '负责人', type: 'text', ord: 2, unique: false, config: {} },
      { id: 'c_state', name: '阶段', type: 'single_select', ord: 3, unique: false, config: { options: [{ id: 's1', label: '进行中', color: 'blue' }] } },
    ]
    const genericTable: TableSummary = {
      ...sampleTable,
      id: 'tbl_generic_gallery_01',
      name: '通用项目清单',
      primaryColId: 'c_auto',
      rowEstimate: 2,
      columns: genericCols,
    }
    const genericRows: TableRow[] = [
      {
        id: 'row_gen_1',
        rowSeq: 1,
        version: 1,
        cells: { c_auto: '', c_label: '季度预算复核', c_owner: '林工', c_state: 's1' },
        createdAt: '2026-12-09T10:00:00Z',
        updatedAt: '2026-12-09T10:00:00Z',
      },
      {
        id: 'row_gen_2',
        rowSeq: 2,
        version: 1,
        cells: { c_auto: '', c_label: '', c_owner: '' },
        createdAt: '2026-12-09T10:00:00Z',
        updatedAt: '2026-12-09T10:00:00Z',
      },
    ]

    const api = makeApi()
    vi.spyOn(api, 'table').mockResolvedValue({ table: genericTable, permissions: fullPerms })
    vi.spyOn(api, 'queryTableRows').mockResolvedValue({
      rows: genericRows,
      nextCursor: '',
      hasMore: false,
      total: 2,
      totalExact: true,
      revision: 1,
      columns: genericCols,
    })
    vi.spyOn(api, 'postTablePresence').mockResolvedValue({ viewers: [] })

    const { container } = render(
      <ToastProvider>
        <DataTableView
          api={api}
          table={genericTable}
          permissions={fullPerms}
          availableTables={[genericTable]}
          currentUserId="user_generic_test"
        />
      </ToastProvider>,
    )

    expect(screen.getByRole('heading', { name: '通用项目清单' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '画册' }))

    // Card 1 falls back to first non-empty visible text column ('项目条目') and skips duplicating it in metadata
    expect(await screen.findByRole('heading', { level: 3, name: '季度预算复核' })).toBeTruthy()
    expect(screen.queryAllByText('季度预算复核')).toHaveLength(1)
    expect(screen.getByText('林工')).toBeTruthy()
    // Card 2 has all empty text columns -> generic fallback
    expect(screen.getByRole('heading', { level: 3, name: '未命名行' })).toBeTruthy()
    // No image columns -> no cover selector or compare button; renders text-only cards cleanly
    expect(screen.queryByLabelText('画册封面图片列')).toBeNull()
    expect(screen.queryByRole('button', { name: '双图对比' })).toBeNull()
    expect(container.querySelectorAll('.data-table-gallery-card.is-text-only')).toHaveLength(2)
  })
})
