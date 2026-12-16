import { memo } from 'react'
import type { Dispatch, FormEvent, MutableRefObject, RefObject, SetStateAction } from 'react'
import { Check } from 'lucide-react'
import type { PlatformApi } from '@/api'
import {
  extractAttachmentIds,
  extractImageRefs,
  extractRelationLinks,
} from '@/table-contract'
import type {
  TableColumn,
  TableNumberFormat,
  TableRow,
  TableSummary,
} from '@/table-contract'
import type { Member } from '@/types'
import { Button, ConfirmDialog, Modal } from '@/ui'
import { FormField } from '@/form-controls'
import { errorMessage } from '@/use-platform'
import { TableContextMenu } from '@/table-cell-overlay'
import { TableColumnModal } from '@/table-column-modal'
import {
  TableAttachmentPickerModal,
  TableCsvImportModal,
  TableRelationPickerModal,
  TableRowDrawer,
} from '@/table-row-drawer'
import type { CsvImportProgress, TableRowDrawerHandle } from '@/table-row-drawer'
import { TableImageLightboxModal, TableImagePickerModal } from '@/table-image-widgets'
import { TableShareModal } from '@/table-share-modal'
import type {
  CellTargetState,
  ContextMenuState,
  LightboxState,
  PublicTableShareAdapter,
  RichTextEditorState,
} from './types'
import { saveStoredNumberFormat } from './table-view-helpers'

type ToastLike = {
  success: (message: string) => void
  error: (message: string) => void
}

export type TableModalsAndDrawerProps = {
  api: PlatformApi
  table: TableSummary
  setTable: Dispatch<SetStateAction<TableSummary>>
  availableTables: readonly TableSummary[]
  projectMembers: readonly Member[]
  currentUserId?: string
  publicShare?: PublicTableShareAdapter
  isPublic: boolean
  canWriteRows: boolean
  canShare: boolean
  mutating: boolean
  columns: readonly TableColumn[]
  cachedRows: readonly TableRow[]
  numberFormats: Record<string, TableNumberFormat>
  setNumberFormats: Dispatch<SetStateAction<Record<string, TableNumberFormat>>>
  selectedRowCount: number
  minRevisionRef: MutableRefObject<number>
  drawerRef: RefObject<TableRowDrawerHandle | null>
  drawerRefreshKey: number
  renameFormId: string
  contextMenu: ContextMenuState | null
  setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>
  columnModal: { existing?: TableColumn; insertOrd?: number } | null
  setColumnModal: Dispatch<SetStateAction<{ existing?: TableColumn; insertOrd?: number } | null>>
  richTextEditor: RichTextEditorState | null
  setRichTextEditor: Dispatch<SetStateAction<RichTextEditorState | null>>
  relationPickerTarget: CellTargetState | null
  setRelationPickerTarget: Dispatch<SetStateAction<CellTargetState | null>>
  attachmentPickerTarget: CellTargetState | null
  setAttachmentPickerTarget: Dispatch<SetStateAction<CellTargetState | null>>
  imagePickerTarget: CellTargetState | null
  setImagePickerTarget: Dispatch<SetStateAction<CellTargetState | null>>
  lightboxState: LightboxState | null
  setLightboxState: Dispatch<SetStateAction<LightboxState | null>>
  drawerTarget: { tableId: string; rowId: string } | null
  setDrawerTarget: Dispatch<SetStateAction<{ tableId: string; rowId: string } | null>>
  csvImportOpen: boolean
  setCsvImportOpen: Dispatch<SetStateAction<boolean>>
  shareModalOpen: boolean
  setShareModalOpen: Dispatch<SetStateAction<boolean>>
  renameTableOpen: boolean
  setRenameTableOpen: Dispatch<SetStateAction<boolean>>
  renameTableName: string
  setRenameTableName: Dispatch<SetStateAction<string>>
  renameTableDesc: string
  setRenameTableDesc: Dispatch<SetStateAction<string>>
  deleteColumnTarget: TableColumn | null
  setDeleteColumnTarget: Dispatch<SetStateAction<TableColumn | null>>
  deleteRowsOpen: boolean
  setDeleteRowsOpen: Dispatch<SetStateAction<boolean>>
  deleteTableOpen: boolean
  setDeleteTableOpen: Dispatch<SetStateAction<boolean>>
  setFocusedRowId: Dispatch<SetStateAction<string | null>>
  onTableChanged?: (table: TableSummary) => void
  onNavigateToTable?: (tableId: string) => void
  onReloadRows: (explicitMinRevision?: number, preserveViewport?: boolean) => Promise<void>
  onPatchRow: (rowId: string, cells: Record<string, unknown>, expectedVersion?: number) => Promise<void>
  onImportRows: (importedRows: Record<string, unknown>[], onProgress?: (progress: CsvImportProgress) => void) => Promise<void>
  onRenameTable: (event: FormEvent) => Promise<void>
  onDeleteColumn: (column: TableColumn) => Promise<void>
  onBulkDeleteRows: () => Promise<void>
  onDeleteTable: () => Promise<void>
  toast: ToastLike
}

export const TableModalsAndDrawer = memo(function TableModalsAndDrawer({
  api,
  table,
  setTable,
  availableTables,
  projectMembers,
  currentUserId,
  publicShare,
  isPublic,
  canWriteRows,
  canShare,
  mutating,
  columns,
  cachedRows,
  numberFormats,
  setNumberFormats,
  selectedRowCount,
  minRevisionRef,
  drawerRef,
  drawerRefreshKey,
  renameFormId,
  contextMenu,
  setContextMenu,
  columnModal,
  setColumnModal,
  richTextEditor,
  setRichTextEditor,
  relationPickerTarget,
  setRelationPickerTarget,
  attachmentPickerTarget,
  setAttachmentPickerTarget,
  imagePickerTarget,
  setImagePickerTarget,
  lightboxState,
  setLightboxState,
  drawerTarget,
  setDrawerTarget,
  csvImportOpen,
  setCsvImportOpen,
  shareModalOpen,
  setShareModalOpen,
  renameTableOpen,
  setRenameTableOpen,
  renameTableName,
  setRenameTableName,
  renameTableDesc,
  setRenameTableDesc,
  deleteColumnTarget,
  setDeleteColumnTarget,
  deleteRowsOpen,
  setDeleteRowsOpen,
  deleteTableOpen,
  setDeleteTableOpen,
  setFocusedRowId,
  onTableChanged,
  onNavigateToTable,
  onReloadRows,
  onPatchRow,
  onImportRows,
  onRenameTable,
  onDeleteColumn,
  onBulkDeleteRows,
  onDeleteTable,
  toast,
}: TableModalsAndDrawerProps) {
  return (
    <>
      {contextMenu ? (
        <TableContextMenu
          clientX={contextMenu.clientX}
          clientY={contextMenu.clientY}
          headerLabel={contextMenu.headerLabel}
          entries={contextMenu.entries}
          onClose={() => setContextMenu(null)}
        />
      ) : null}

      {columnModal ? (
        <TableColumnModal
          api={api}
          table={table}
          existingColumn={columnModal.existing}
          insertOrd={columnModal.insertOrd}
          availableTables={availableTables}
          initialNumberFormat={columnModal.existing ? numberFormats[columnModal.existing.id] : 'number'}
          onClose={() => setColumnModal(null)}
          onSaved={({ table: updatedTable, column: savedCol, numberFormat }) => {
            setTable(updatedTable)
            onTableChanged?.(updatedTable)
            minRevisionRef.current = Math.max(minRevisionRef.current, updatedTable.revision)
            if (savedCol && numberFormat) {
              saveStoredNumberFormat(updatedTable.id, savedCol.id, numberFormat)
              setNumberFormats((prev) => ({ ...prev, [savedCol.id]: numberFormat }))
            }
            setColumnModal(null)
            void onReloadRows(updatedTable.revision)
            toast.success(columnModal.existing ? '列配置已更新' : '已添加新列')
          }}
        />
      ) : null}

      {richTextEditor ? (
        <Modal
          title={`${richTextEditor.col.type === 'json' ? 'JSON 编辑器' : '长文本'} · ${richTextEditor.col.name}`}
          wide
          close={() => setRichTextEditor(null)}
        >
          <div className="dialog-body">
            <textarea
              className={`table-drawer-textarea${richTextEditor.col.type === 'json' ? ' table-drawer-json' : ''}`}
              aria-label={richTextEditor.col.name}
              rows={10}
              readOnly={!canWriteRows}
              value={richTextEditor.draft}
              onChange={(event) => setRichTextEditor((cur) => (cur ? { ...cur, draft: event.target.value } : cur))}
            />
            <div className="dialog-actions">
              <Button variant="quiet" onClick={() => setRichTextEditor(null)}>{canWriteRows ? '取消' : '关闭'}</Button>
              {canWriteRows ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    const target = richTextEditor
                    let payload: unknown = target.draft
                    if (target.draft.trim() === '') {
                      payload = null
                    } else if (target.col.type === 'json') {
                      try {
                        payload = JSON.parse(target.draft)
                      } catch {
                        toast.error('JSON 格式无效，请检查括号与引号。')
                        return
                      }
                    }
                    setRichTextEditor(null)
                    void onPatchRow(target.row.id, { [target.col.id]: payload }, target.row.version).catch((caught) =>
                      toast.error(errorMessage(caught)),
                    )
                  }}
                >
                  <Check size={14} />保存
                </Button>
              ) : null}
            </div>
          </div>
        </Modal>
      ) : null}

      {relationPickerTarget && relationPickerTarget.col.config.targetTableId ? (
        <TableRelationPickerModal
          api={api}
          targetTableId={relationPickerTarget.col.config.targetTableId}
          targetTableName={availableTables.find((t) => t.id === relationPickerTarget.col.config.targetTableId)?.name}
          initialLinks={extractRelationLinks(relationPickerTarget.row.cells[relationPickerTarget.col.id])}
          onClose={() => setRelationPickerTarget(null)}
          onSave={async (rowIds) => {
            await onPatchRow(
              relationPickerTarget.row.id,
              { [relationPickerTarget.col.id]: rowIds.length > 0 ? rowIds : null },
              relationPickerTarget.row.version,
            )
          }}
        />
      ) : null}

      {attachmentPickerTarget ? (
        <TableAttachmentPickerModal
          api={api}
          projectId={table.projectId}
          initialAssetIds={extractAttachmentIds(attachmentPickerTarget.row.cells[attachmentPickerTarget.col.id])}
          onClose={() => setAttachmentPickerTarget(null)}
          onSave={async (assetIds) => {
            await onPatchRow(
              attachmentPickerTarget.row.id,
              { [attachmentPickerTarget.col.id]: assetIds.length > 0 ? assetIds : null },
              attachmentPickerTarget.row.version,
            )
          }}
        />
      ) : null}

      {imagePickerTarget ? (
        <TableImagePickerModal
          api={api}
          projectId={table.projectId}
          columnName={imagePickerTarget.col.name}
          initialRefs={extractImageRefs(imagePickerTarget.row.cells[imagePickerTarget.col.id])}
          onClose={() => setImagePickerTarget(null)}
          onSave={async (refs) => {
            await onPatchRow(
              imagePickerTarget.row.id,
              { [imagePickerTarget.col.id]: refs.length > 0 ? refs : null },
              imagePickerTarget.row.version,
            )
          }}
        />
      ) : null}

      {lightboxState ? (
        <TableImageLightboxModal
          origin={api.origin}
          refs={lightboxState.refs}
          initialIndex={lightboxState.index}
          columnName={lightboxState.columnName}
          publicScope={
            publicShare && lightboxState.rowId
              ? {
                  shareToken: publicShare.shareToken,
                  viewToken: publicShare.viewToken,
                  visitorId: publicShare.visitorId,
                  rowId: lightboxState.rowId,
                }
              : undefined
          }
          onClose={() => setLightboxState(null)}
        />
      ) : null}

      {drawerTarget ? (() => {
        const isCurrentTableDrawer = drawerTarget.tableId === table.id
        const curIdx = isCurrentTableDrawer ? cachedRows.findIndex((r) => r.id === drawerTarget.rowId) : -1
        const prevRowId = curIdx > 0 ? cachedRows[curIdx - 1]?.id : undefined
        const nextRowId = curIdx >= 0 && curIdx < cachedRows.length - 1 ? cachedRows[curIdx + 1]?.id : undefined
        return (
          <TableRowDrawer
            key={`${drawerTarget.tableId}:${drawerTarget.rowId}`}
            ref={drawerRef}
            api={api}
            tableId={drawerTarget.tableId}
            rowId={drawerTarget.rowId}
            refreshKey={drawerRefreshKey}
            initialTable={isCurrentTableDrawer ? table : undefined}
            initialRow={curIdx >= 0 ? cachedRows[curIdx] : undefined}
            canWrite={isCurrentTableDrawer && canWriteRows}
            numberFormats={isCurrentTableDrawer ? numberFormats : undefined}
            isPublicShare={isPublic}
            previousRowId={prevRowId}
            nextRowId={nextRowId}
            onNavigateRow={(targetId) => {
              setFocusedRowId(targetId)
              setDrawerTarget({ tableId: table.id, rowId: targetId })
            }}
            onClose={() => setDrawerTarget(null)}
            onPatchRow={isCurrentTableDrawer ? onPatchRow : undefined}
            onOpenLinkedRow={(nextTableId, nextRowIdTarget) => {
              if (nextTableId === table.id) {
                setDrawerTarget({ tableId: nextTableId, rowId: nextRowIdTarget })
              } else {
                setDrawerTarget({ tableId: nextTableId, rowId: nextRowIdTarget })
                onNavigateToTable?.(nextTableId)
              }
            }}
            onOpenRelationPicker={(row, col) => setRelationPickerTarget({ row, col })}
            onOpenAttachmentPicker={(row, col) => setAttachmentPickerTarget({ row, col })}
            onOpenImagePicker={(row, col) => setImagePickerTarget({ row, col })}
            onPreviewImages={(refs, index, columnName) => setLightboxState({ refs, index, columnName })}
          />
        )
      })() : null}

      {csvImportOpen ? (
        <TableCsvImportModal columns={[...columns]} onClose={() => setCsvImportOpen(false)} onImportRows={onImportRows} />
      ) : null}

      {shareModalOpen && canShare ? (
        <TableShareModal
          api={api}
          table={table}
          origin={api.origin}
          currentUserId={currentUserId}
          members={projectMembers}
          onClose={() => setShareModalOpen(false)}
        />
      ) : null}

      {renameTableOpen ? (
        <Modal title="编辑表格信息" close={() => setRenameTableOpen(false)} preventClose={mutating}>
          <form className="dialog-body" onSubmit={(event) => void onRenameTable(event)}>
            <FormField label="表格名称" htmlFor={`${renameFormId}-name`} required>
              <input
                id={`${renameFormId}-name`}
                autoFocus
                required
                maxLength={120}
                value={renameTableName}
                disabled={mutating}
                onChange={(event) => setRenameTableName(event.target.value)}
              />
            </FormField>
            <FormField label="说明" htmlFor={`${renameFormId}-desc`}>
              <input
                id={`${renameFormId}-desc`}
                maxLength={240}
                value={renameTableDesc}
                disabled={mutating}
                onChange={(event) => setRenameTableDesc(event.target.value)}
              />
            </FormField>
            <div className="dialog-actions">
              <Button variant="quiet" disabled={mutating} onClick={() => setRenameTableOpen(false)}>取消</Button>
              <Button type="submit" variant="primary" disabled={mutating || !renameTableName.trim()}>
                {mutating ? '保存中…' : '保存'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteColumnTarget)}
        title={`删除列「${deleteColumnTarget?.name ?? ''}」？`}
        description="删除后该列的所有单元格数据将被清除且无法恢复。"
        confirmLabel="确认删除"
        busyLabel="删除中…"
        variant="danger"
        busy={mutating}
        onCancel={() => { if (!mutating) setDeleteColumnTarget(null) }}
        onConfirm={() => { if (deleteColumnTarget) void onDeleteColumn(deleteColumnTarget) }}
      />

      <ConfirmDialog
        open={deleteRowsOpen}
        title={`删除已选的 ${selectedRowCount} 行记录？`}
        description="删除后所选记录及关联引用将无法恢复。"
        confirmLabel="确认删除"
        busyLabel="删除中…"
        variant="danger"
        busy={mutating}
        onCancel={() => { if (!mutating) setDeleteRowsOpen(false) }}
        onConfirm={() => void onBulkDeleteRows()}
      />

      <ConfirmDialog
        open={deleteTableOpen}
        title={`删除表格「${table.name}」？`}
        description="将永久删除此数据表格及其所有数据行、快照与分享链接。"
        confirmLabel="永久删除"
        busyLabel="删除中…"
        variant="danger"
        busy={mutating}
        onCancel={() => { if (!mutating) setDeleteTableOpen(false) }}
        onConfirm={() => void onDeleteTable()}
      />
    </>
  )
})
