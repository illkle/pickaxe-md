import { EditorView } from "@codemirror/view"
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

export interface TableMenuItem {
  readonly id: string
  readonly label: string
  readonly disabled?: boolean
  readonly separatorBefore?: boolean
  readonly children?: readonly TableMenuItem[]
  readonly run?: () => void
}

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

const open = new WeakMap<EditorView, () => void>()

export function showMenu(event: MouseEvent, ctx: TableContext, options: TableOptions, keyboard = false) {
  const { view, cell } = ctx
  if (event.defaultPrevented || options.contextMenu === false) return
  const base = defaults(ctx)
  const items = options.menuItems?.(base, ctx) ?? base
  open.get(view)?.()
  event.preventDefault()
  if (options.onContextMenu) return options.onContextMenu(event, ctx, items)
  if (!items.length) return

  const doc = cell.ownerDocument, win = doc.defaultView!
  const controller = new win.AbortController()
  const listen = { capture: true, signal: controller.signal }
  const panels: HTMLElement[] = []
  function trim(from: number) {
    for (const el of panels.splice(from)) el.remove()
  }
  function close(restore = false) {
    if (controller.signal.aborted) return
    controller.abort()
    trim(0)
    open.delete(view)
    if (restore && cell.isConnected) {
      const target = cell.querySelector<HTMLElement>(".cm-lp-cell-editor .cm-content") ?? cell
      target.focus({ preventScroll: true })
    }
  }
  open.set(view, close)
  const outside = (e: Event) => {
    if (!panels.some(panel => e.composedPath().includes(panel))) close()
  }
  doc.addEventListener("pointerdown", outside, listen)
  doc.addEventListener("focusin", outside, listen)
  doc.addEventListener("scroll", outside, listen)
  win.addEventListener("resize", () => close(), listen)
  win.addEventListener("blur", () => close(), { signal: controller.signal })

  function panel(entries: readonly TableMenuItem[], x: number, y: number, parent?: HTMLButtonElement) {
    const menu = doc.createElement("div")
    const depth = panels.push(menu) - 1
    menu.className = "cm-lp-table-menu"
    menu.setAttribute("role", "menu")
    menu.setAttribute("aria-label", parent?.textContent ?? "Table")
    menu.tabIndex = -1
    const buttons: HTMLButtonElement[] = []
    function focus(index: number) {
      const enabled = buttons.filter(b => !b.disabled)
      const next = enabled[(index + enabled.length) % enabled.length]
      const target = next ?? menu
      target.focus({ preventScroll: true })
      next?.scrollIntoView({ block: "nearest" })
    }
    function submenu(button: HTMLButtonElement, item: TableMenuItem, enter: boolean) {
      trim(depth + 1)
      for (const b of buttons) if (b.hasAttribute("aria-expanded")) b.setAttribute("aria-expanded", "false")
      if (!button.disabled && item.children?.length) {
        button.setAttribute("aria-expanded", "true")
        const rect = button.getBoundingClientRect()
        const child = panel(item.children, rect.right, rect.top - 5, button)
        if (enter) child.focus(0)
      }
    }
    for (const item of entries) {
      if (item.separatorBefore && buttons.length) {
        const rule = doc.createElement("div")
        rule.setAttribute("role", "separator")
        menu.append(rule)
      }
      const button = doc.createElement("button")
      button.type = "button"
      button.tabIndex = -1
      button.setAttribute("role", "menuitem")
      button.dataset.action = item.id
      button.textContent = item.label
      button.disabled = !!item.disabled || (!item.run && !item.children?.length)
      if (item.children?.length) {
        button.setAttribute("aria-haspopup", "menu")
        button.setAttribute("aria-expanded", "false")
      }
      button.onpointerenter = () => {
        if (!button.disabled) button.focus({ preventScroll: true })
        submenu(button, item, false)
      }
      button.onclick = () => {
        if (item.children?.length) submenu(button, item, true)
        else { close(true); item.run?.() }
      }
      buttons.push(button)
      menu.append(button)
    }
    menu.onkeydown = e => {
      const current = e.target as HTMLButtonElement
      const index = buttons.filter(b => !b.disabled).indexOf(current)
      if (e.key === "ArrowRight" && current.hasAttribute("aria-haspopup")) current.click()
      else if ((e.key === "ArrowLeft" || e.key === "Escape") && parent) {
        trim(depth)
        parent.setAttribute("aria-expanded", "false")
        parent.focus({ preventScroll: true })
      } else if (e.key === "Escape" || e.key === "Tab") close(true)
      else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
        trim(depth + 1)
        if (current.hasAttribute("aria-expanded")) current.setAttribute("aria-expanded", "false")
        focus(e.key === "Home" ? 0 : e.key === "End" ? -1 : index + (e.key === "ArrowUp" ? -1 : 1))
      } else return
      e.preventDefault()
      e.stopPropagation()
    }
    // A manual popover escapes overflow and transformed editor ancestors.
    // Keep it in the editor's DOM for theme variables and shadow roots.
    menu.popover = "manual"
    view.dom.append(menu)
    menu.showPopover?.()
    const { width, height } = menu.getBoundingClientRect()
    if (parent && x + width > win.innerWidth) x = parent.getBoundingClientRect().left - width
    menu.style.left = Math.max(4, Math.min(x, win.innerWidth - width - 4)) + "px"
    menu.style.top = Math.max(4, Math.min(y, win.innerHeight - height - 4)) + "px"
    return { focus }
  }
  const rect = cell.getBoundingClientRect()
  const root = panel(items, keyboard ? rect.left : event.clientX, keyboard ? rect.bottom : event.clientY)
  if (keyboard) root.focus(0)
  else panels[0].focus({ preventScroll: true })
  return close
}

export const menuTheme = EditorView.baseTheme({
  ".cm-lp-table-menu": {
    position: "fixed", zIndex: "100", margin: "0", inset: "auto", padding: "5px", minWidth: "min(196px, calc(100vw - 20px))",
    maxWidth: "calc(100vw - 20px)", maxHeight: "calc(100vh - 20px)", overflowY: "auto", overscrollBehavior: "contain",
    border: "1px solid var(--cm-lp-border,#8884)", borderRadius: "10px", boxShadow: "0 6px 24px #0003, 0 2px 6px #0002",
    backgroundColor: "light-dark(#fff,#262626)", color: "inherit", font: "13px/1.35 system-ui,sans-serif", outline: "none",
  },
  ".cm-lp-table-menu button": {
    display: "flex", justifyContent: "space-between", alignItems: "center", gap: "18px",
    width: "100%", border: "none", background: "transparent", color: "inherit", borderRadius: "5px",
    padding: "6px 9px", textAlign: "start", font: "inherit", cursor: "pointer", overflowWrap: "anywhere",
  },
  ".cm-lp-table-menu button:focus, .cm-lp-table-menu button[aria-expanded=true]": { background: "#8883", outline: "none" },
  ".cm-lp-table-menu button[aria-haspopup]::after": { content: "'›'", opacity: ".7", fontSize: "16px", lineHeight: "1" },
  ".cm-lp-table-menu button:disabled": { opacity: ".45", cursor: "default" },
  ".cm-lp-table-menu [role=separator]": { margin: "4px", borderTop: "1px solid var(--cm-lp-border,#8885)" },
})
