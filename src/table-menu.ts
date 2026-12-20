import type { EditorView } from "@codemirror/view"
import { closePopup, popup, type MenuItem } from "./menu.js"
import type { TableAction, TableSelection } from "./table-model.js"

export type TableCommand = TableAction | "source" | "copy" | "cut" | "paste" | "clear" | "delete"

export interface TableContext {
  readonly view: EditorView
  readonly cell: HTMLTableCellElement
  /** Zero-based. The first row contains the column headings. */
  readonly row: number
  readonly column: number
  readonly rowCount: number
  readonly columnCount: number
  /** Inclusive rectangle. Null when editing a single cell. */
  readonly selection: Readonly<TableSelection> | null
  /** Markdown before unescaping pipes or expanding soft breaks. */
  readonly text: string
  /** Ignores stale invocations after a document change or widget removal. */
  run(command: TableCommand): void
}

export type TableMenuItem = MenuItem

export interface TableOptions {
  /** Set to false to leave the browser's context menu alone. */
  contextMenu?: boolean
  /** Reorder, rename or replace the commands for this invocation. */
  menuItems?(defaults: readonly TableMenuItem[], context: TableContext): readonly TableMenuItem[]
  /** When provided, the host renders the menu. Call item.run() to invoke an action. */
  onContextMenu?(event: MouseEvent, context: TableContext, items: readonly TableMenuItem[]): void
}

export const labels: Record<TableCommand, string> = {
  addRowAbove: "Insert row above", addRow: "Insert row below", duplicateRow: "Duplicate row",
  removeRow: "Delete row", up: "Move row up", down: "Move row down",
  addColumnBefore: "Insert column before", addColumn: "Insert column after", duplicateColumn: "Duplicate column",
  removeColumn: "Delete column", left: "Move column left", right: "Move column right",
  alignLeft: "Align left", alignCenter: "Align center", alignRight: "Align right",
  ascending: "Sort A to Z", descending: "Sort Z to A",
  columnsAscending: "Sort columns ascending", columnsDescending: "Sort columns descending",
  copy: "Copy", cut: "Cut", paste: "Paste", clear: "Clear selection", delete: "Delete selection", source: "Edit Markdown",
}

function defaults(ctx: TableContext): TableMenuItem[] {
  const item = (id: TableCommand, separatorBefore = false): TableMenuItem =>
    ({ id, label: labels[id], separatorBefore, run: () => ctx.run(id) })
  const align = [item("alignLeft", true), item("alignCenter"), item("alignRight")]
  if (ctx.selection) return [
    item("cut"), item("copy"), item("paste"), ...align, item("clear", true), item("delete"),
  ]
  const row = [item("addRowAbove"), item("addRow")]
  if (ctx.row > 0) row.push(item("up", true))
  if (ctx.row + 1 < ctx.rowCount) row.push(item("down", !ctx.row))
  row.push(item("duplicateRow", true), item("removeRow"))
  const column = [item("addColumnBefore"), item("addColumn")]
  if (ctx.column > 0) column.push(item("left", true))
  if (ctx.column + 1 < ctx.columnCount) column.push(item("right", !ctx.column))
  column.push(...align, item("duplicateColumn", true), item("removeColumn"))
  return [
    { id: "row", label: "Row", children: row },
    { id: "column", label: "Column", children: column },
    item("ascending", true), item("descending"),
  ]
}

export function showMenu(event: MouseEvent, ctx: TableContext, options: TableOptions, keyboard = false) {
  const { view, cell } = ctx
  if (event.defaultPrevented || options.contextMenu === false) return
  const base = defaults(ctx)
  const items = options.menuItems?.(base, ctx) ?? base
  closePopup(view)
  event.preventDefault()
  if (options.onContextMenu) return options.onContextMenu(event, ctx, items)
  return popup(view, items, event, cell, "table", "Table", keyboard, () => {
    const target = cell.querySelector<HTMLElement>(".cm-lp-cell-editor .cm-content") ?? cell
    target.focus({ preventScroll: true })
  })
}
