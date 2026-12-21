import { imageLabels, type ImageCommand, type ImageMenuTarget } from "./block-menu.js"
import type { SelectionRange } from "@codemirror/state"
import { formatMenu, textLabels, textMenu, menuItems, type TextCommand } from "./text-menu.js"
import type { EditorView } from "@codemirror/view"
import { closePopup, popup, type MenuItem } from "./menu.js"
import { targetLabels, targetMenu, type TargetCommand, type TextMenuTarget } from "./menu-target.js"
import type { TableAction, TableSelection } from "./table-model.js"

export type TableMenuTarget = TextMenuTarget | ImageMenuTarget
export type TableCommand = ImageCommand | TableAction | TextCommand | Exclude<TargetCommand, "deleteFootnote"> | "source" | "clear" | "delete"

export interface TableContext {
  readonly view: EditorView
  readonly cell: HTMLTableCellElement
  /** Row and column grips target the first cell on that axis. */
  readonly kind: "cell" | "text" | "selection" | "row" | "column"
  readonly trigger: "keyboard" | "pointer"
  /** Position within cellText. Null on a rectangle, padding or plain text. */
  readonly target: TableMenuTarget | null
  /** True when a pointer targeted the padding around the active editor. */
  readonly onPadding: boolean
  /** UTF-16 offsets in the unescaped cell editor. Null outside text editing. */
  readonly textSelection: SelectionRange | null
  readonly cellText: string
  readonly alignment: "left" | "right" | "center" | null
  /** Zero-based. The first row contains the column headings. */
  readonly row: number
  readonly column: number
  readonly rowCount: number
  readonly columnCount: number
  /** Inclusive rectangle for a selection menu. A grip has its own row or column scope. */
  readonly selection: Readonly<TableSelection> | null
  /** Markdown before unescaping pipes or expanding soft breaks. */
  readonly text: string
  /** Ignores stale invocations after a document change or widget removal. */
  run(command: TableCommand): void
  /** Transform the clicked cell, selection or entire grip target in one undo step.
   * Values use editor text (unescaped pipes and newlines). Returning undefined
   * leaves the original source for that cell alone. */
  updateCells(transform: (text: string, row: number, column: number) => string | undefined): void
}

export type TableMenuItem = MenuItem

export interface TableOptions {
  /** Keep original padding by default. "obsidian" aligns rows on cell entry and edits. */
  formatting?: "preserve" | "obsidian"
  /** Set to false to leave the browser's context menu alone. */
  contextMenu?: boolean
  /** Reorder, rename or replace the commands for this invocation. */
  menuItems?(defaults: readonly TableMenuItem[], context: TableContext): readonly TableMenuItem[]
  /** When provided, the host renders the menu. Call item.run() to invoke an action. */
  onContextMenu?(event: MouseEvent, context: TableContext, items: readonly TableMenuItem[]): void
}

export const tableActions: Record<TableAction | "source", string> = {
  addRowAbove: "Add row above", addRow: "Add row below", duplicateRow: "Duplicate row",
  removeRow: "Delete row", up: "Move row up", down: "Move row down",
  addColumnBefore: "Add column to the left", addColumn: "Add column to the right", duplicateColumn: "Duplicate column",
  removeColumn: "Delete column", left: "Move column left", right: "Move column right",
  alignLeft: "Align left", alignCenter: "Align center", alignRight: "Align right",
  ascending: "Sort by column (A to Z)", descending: "Sort by column (Z to A)",
  columnsAscending: "Sort columns ascending", columnsDescending: "Sort columns descending",
  source: "Edit Markdown",
}
const labels: Record<TableCommand, string> = {
  ...imageLabels, ...textLabels, ...targetLabels, ...tableActions,
  clear: "Clear cells", delete: "Delete cells",
}

function defaults(ctx: TableContext): TableMenuItem[] {
  const item = (id: TableCommand, separatorBefore = false): TableMenuItem =>
    ({ id, label: labels[id], separatorBefore, run: () => ctx.run(id) })
  const align = [item("alignLeft", true), item("alignCenter"), item("alignRight")]
  if (ctx.selection) return [
    formatMenu(item), ...align, item("clear", true), item("delete"),
  ]
  const row = [item("addRowAbove"), item("addRow")]
  if (ctx.row > 0) row.push(item("up", true))
  if (ctx.row + 1 < ctx.rowCount) row.push(item("down", !ctx.row))
  row.push(item("duplicateRow", true), item("removeRow"))
  if (ctx.kind === "row") return row
  const column = [item("addColumnBefore", ctx.kind === "column"), item("addColumn")]
  if (ctx.column > 0) column.push(item("left", true))
  if (ctx.column + 1 < ctx.columnCount) column.push(item("right", !ctx.column))
  column.push(...align, item("duplicateColumn", true), item("removeColumn"))
  if (ctx.kind === "column") return [item("ascending"), item("descending"), ...column]
  const range = ctx.textSelection
  const text = targetMenu(range ? textMenu(item, undefined, undefined, ctx.cellText.slice(range.from, range.to)) : [],
    ctx.view, ctx.target?.kind === "image" ? null : ctx.target, command => { if (command !== "deleteFootnote") ctx.run(command) }, !!range, true)
  if (ctx.onPadding) return text
  return [
    ...text, { id: "row", label: "Row", children: row, separatorBefore: !!text.length },
    { id: "column", label: "Column", children: column },
    item("ascending", true), item("descending"),
  ]
}

export function showMenu(event: MouseEvent, ctx: TableContext, options: TableOptions,
  keyboard = false, rendered?: MenuItem[], checked?: ReadonlySet<string>) {
  const { view, cell } = ctx
  if (event.defaultPrevented || options.contextMenu === false) return
  const base = menuItems(rendered ?? defaults(ctx), checked)
  const items = options.menuItems?.(base, ctx) ?? base
  closePopup(view)
  event.preventDefault()
  if (options.onContextMenu) {
    options.onContextMenu(event, ctx, items)
    return
  }
  return popup(view, items, event, cell, "table", "Table", keyboard, () => {
    const target = cell.querySelector<HTMLElement>(".cm-lp-cell-editor .cm-content") ?? cell.closest("table") ?? cell
    target.focus({ preventScroll: true })
  })
}
