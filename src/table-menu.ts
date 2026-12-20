import type { SelectionRange } from "@codemirror/state"
import { formatLabels, type FormatCommand } from "./format.js"
import { tableIcon } from "./table-icons.js"
import { palette } from "./colors.js"
import type { EditorView } from "@codemirror/view"
import { closePopup, popup, type MenuItem } from "./menu.js"
import type { TableAction, TableSelection } from "./table-model.js"

export type TableCommand = TableAction | FormatCommand | "link" | "externalLink" | "selectAll" | "pastePlain" | "source" | "copy" | "cut" | "paste" | "clear" | "delete"

export interface TableContext {
  readonly view: EditorView
  readonly cell: HTMLTableCellElement
  readonly kind: "cell" | "text" | "selection"
  readonly trigger: "keyboard" | "pointer"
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
  /** Inclusive rectangle. Null when editing a single cell. */
  readonly selection: Readonly<TableSelection> | null
  /** Markdown before unescaping pipes or expanding soft breaks. */
  readonly text: string
  /** Ignores stale invocations after a document change or widget removal. */
  run(command: TableCommand): void
  /** Transform the clicked cell or the selected rectangle in one undo step.
   * Values use editor text (unescaped pipes and newlines). Returning undefined
   * leaves the original source for that cell alone. */
  updateCells(transform: (text: string, row: number, column: number) => string | undefined): void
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
  ...formatLabels, link: "Add link", externalLink: "Add external link", selectAll: "Select all", pastePlain: "Paste as plain text",
  addRowAbove: "Add row above", addRow: "Add row below", duplicateRow: "Duplicate row",
  removeRow: "Delete row", up: "Move row up", down: "Move row down",
  addColumnBefore: "Add column to the left", addColumn: "Add column to the right", duplicateColumn: "Duplicate column",
  removeColumn: "Delete column", left: "Move column left", right: "Move column right",
  alignLeft: "Align left", alignCenter: "Align center", alignRight: "Align right",
  ascending: "Sort by column (A to Z)", descending: "Sort by column (Z to A)",
  columnsAscending: "Sort columns ascending", columnsDescending: "Sort columns descending",
  copy: "Copy", cut: "Cut", paste: "Paste", clear: "Clear cells", delete: "Delete cells", source: "Edit Markdown",
}

function defaults(ctx: TableContext): TableMenuItem[] {
  const item = (id: TableCommand, separatorBefore = false): TableMenuItem =>
    ({ id, label: labels[id], separatorBefore, run: () => ctx.run(id) })
  const align = [item("alignLeft", true), item("alignCenter"), item("alignRight")]
  const format: TableMenuItem = {
    id: "format", label: "Format", children: [
      item("bold"), item("italic"), item("strikethrough"),
      { id: "highlight", label: labels.highlight, children: palette.map(({ label, color, symbol }) => ({
        ...item(("highlight" + label) as FormatCommand), swatch: symbol ? color : undefined,
      })) },
      item("code"), item("comment"), item("clearFormatting", true),
    ],
  }
  if (ctx.selection) return [
    format, ...align, item("clear", true), item("delete"),
  ]
  const row = [item("addRowAbove"), item("addRow")]
  if (ctx.row > 0) row.push(item("up", true))
  if (ctx.row + 1 < ctx.rowCount) row.push(item("down", !ctx.row))
  row.push(item("duplicateRow", true), item("removeRow"))
  const column = [item("addColumnBefore"), item("addColumn")]
  if (ctx.column > 0) column.push(item("left", true))
  if (ctx.column + 1 < ctx.columnCount) column.push(item("right", !ctx.column))
  column.push(...align, item("duplicateColumn", true), item("removeColumn"))
  const text: TableMenuItem[] = ctx.textSelection ? [
    item("link"), item("externalLink"), format,
    { id: "paragraph", label: "Paragraph", disabled: true },
    { id: "insert", label: "Insert", disabled: true },
    item("cut", true), item("copy"), item("paste"), item("pastePlain"), item("selectAll"),
  ] : []
  if (ctx.onPadding) return text
  return [
    ...text, { id: "row", label: "Row", children: row, separatorBefore: !!text.length },
    { id: "column", label: "Column", children: column },
    item("ascending", true), item("descending"),
  ]
}

export function showMenu(event: MouseEvent, ctx: TableContext, options: TableOptions, keyboard = false) {
  const { view, cell } = ctx
  if (event.defaultPrevented || options.contextMenu === false) return
  const decorate = (item: TableMenuItem): TableMenuItem => ({
    ...item, icon: tableIcon(item.id), children: item.children?.map(decorate),
  })
  const base = defaults(ctx).map(decorate)
  const items = options.menuItems?.(base, ctx) ?? base
  closePopup(view)
  event.preventDefault()
  if (options.onContextMenu) return options.onContextMenu(event, ctx, items)
  return popup(view, items, event, cell, "table", "Table", keyboard, () => {
    const target = cell.querySelector<HTMLElement>(".cm-lp-cell-editor .cm-content") ?? cell.closest("table") ?? cell
    target.focus({ preventScroll: true })
  })
}
