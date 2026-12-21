import { EditorState } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { bounds, type Cell, type TableSelection } from "./table-model.js"
import { selectionLock } from "./table-cell.js"

export function same(a: Cell | undefined, b: Cell) { return a?.row === b.row && a.col === b.col }

export class CellSelection {
  area?: { anchor: Cell, head: Cell, bounds: TableSelection }
  private lockTimer?: number

  constructor(private readonly table: HTMLTableElement, private readonly editor: () => EditorView | undefined) {}

  destroy() { this.table.ownerDocument.defaultView?.clearTimeout(this.lockTimer) }

  // A rectangle keeps the cell editor mounted for its caret, keyboard
  // navigation and clipboard. Once the selection settles, plain input
  // must not change the first cell underneath the rectangle.
  private lockCell(locked: boolean) {
    const win = this.table.ownerDocument.defaultView!
    win.clearTimeout(this.lockTimer)
    const editor = this.editor()
    if (!editor || editor.state.readOnly === locked) return
    const apply = () => {
      if (editor === this.editor() && !!this.area === locked)
        editor.dispatch({ effects: selectionLock.reconfigure(locked ? EditorState.readOnly.of(true) : []) })
    }
    if (locked) this.lockTimer = win.setTimeout(apply, 50)
    else apply()
  }

  deselect(changing = false) {
    if (!this.area) return
    for (const el of Array.from(this.table.querySelectorAll("[aria-selected=true]"))) {
      el.removeAttribute("aria-selected")
      el.removeAttribute("data-edges")
    }
    this.area = undefined
    if (!changing) this.lockCell(false)
    this.table.classList.remove("cm-lp-has-selection")
  }
  select(anchor: Cell, head: Cell, force = false) {
    if (!this.table.rows[head.row]?.cells[head.col]) return
    if (this.area && same(this.area.anchor, anchor) && same(this.area.head, head) && (force || !same(anchor, head))) return
    if (same(anchor, head) && !force) return this.deselect()
    this.deselect(true)
    const area = bounds(anchor, head)
    this.area = { anchor, head, bounds: area }
    this.lockCell(true)
    this.table.classList.add("cm-lp-has-selection")
    for (let row = area.top; row <= area.bottom; row++) for (let col = area.left; col <= area.right; col++) {
      const cell = this.table.rows[row].cells[col]
      cell.setAttribute("aria-selected", "true")
      cell.dataset.edges = [row === area.top && "top", row === area.bottom && "bottom",
        col === area.left && "left", col === area.right && "right"].filter(Boolean).join(" ")
    }
  }
}
