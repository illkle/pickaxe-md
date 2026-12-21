import { nativeRange, nativeSelection } from "./dom-selection.js"
import { isolateHistory, redo, undo } from "@codemirror/commands"
import { EditorSelection, Text, Transaction, type SelectionRange } from "@codemirror/state"
import { selectionStyles } from "./format-state.js"
import { EditorView, type ViewUpdate } from "@codemirror/view"
import { inlineKeys, type InlineHTML, type InlineImage } from "./inline-editor.js"
import { blockMenu, isImageCommand, runImageCommand } from "./block-menu.js"
import { activateLink, dragTargets } from "./markers.js"
import { isFormat, type FormatCommand } from "./format.js"
import { numberCellNotes } from "./rendered-text.js"
import { measurePoint, cellTarget, paint, place, startEditing, type Placement } from "./table-cell.js"
import { isTargetCommand, runTarget, textTarget } from "./menu-target.js"
import { isTextCommand, runTextCommand } from "./text-menu.js"
import { clipboardEvent, clipboardCommand, parseCells } from "./table-clipboard.js"
import { closestCell, installTools, moveGrip, type Axis } from "./table-tools.js"
import { keyboardMenuEvent } from "./menu.js"
import { showMenu, type TableCommand, type TableContext, type TableOptions } from "./table-menu.js"
import { fixedDirection, textFlow } from "./direction.js"
import { bounds, cellText, tableModel, type Cell, type TableData, type TableModel, type TableSelection } from "./table-model.js"
import { CellSelection, same } from "./table-selection.js"
import { moveArrow } from "./table-navigation.js"
import { dragPlacement, TableDrag } from "./table-drag.js"
import { formatCells, sourceRanges, tableEdits, type RowPatch, type RangeFormat } from "./table-editing.js"

export const grids = new WeakMap<HTMLElement, TableGrid>()

function inside({ top, bottom, left, right }: TableSelection, { row, col }: Cell) {
  return row >= top && row <= bottom && col >= left && col <= right
}

// The native caret may already have moved on mousedown. Capture it for
// a host action before the asynchronous selectionchange reaches CM. Do
// not round-trip through MouseEvent.clientX, which loses subpixel data.
function menuSelection(editor: EditorView) {
  const native = nativeSelection(editor.dom)
  if (editor.hasFocus && native?.isCollapsed && native.anchorNode && editor.contentDOM.contains(native.anchorNode))
    return EditorSelection.cursor(editor.posAtDOM(native.anchorNode, native.anchorOffset))
  return editor.state.selection.main
}

export function visibleGrids(view: EditorView) {
  return Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-lp-table:not(.cm-lp-static-table)"), el => grids.get(el)!)
}

// Changing a column width can touch every row. Keep intervening cells and
// their mapped positions intact for the host's annotations and change filters.
export class TableGrid {
  readonly box: HTMLElement
  readonly table: HTMLTableElement
  private model
  private current = { row: 0, col: 0 }
  private editing?: { pos: Cell, editor: EditorView, entered?: boolean, input?: { text: string, leading: number } }
  private readonly selection: CellSelection
  private get area() { return this.selection.area }
  private readonly drag: TableDrag
  private closeMenu?: () => void
  private ignoreClick = false
  private restoring = false
  private pendingAlignment = false
  private readonly previews = new Map<HTMLTableCellElement, AbortController>()
  constructor(readonly view: EditorView, public raw: string, readonly options: TableOptions,
    readonly image: InlineImage | undefined, readonly html: InlineHTML | undefined,
    private readonly reveal: (from: number, to: number) => void, passive = false) {
    const doc = view.dom.ownerDocument
    const box = this.box = doc.createElement("div")
    this.drag = new TableDrag(box)
    grids.set(box, this)
    this.model = tableModel(raw)
    box.className = passive ? "cm-lp-table cm-lp-static-table" : "cm-lp-table"
    const table = this.table = doc.createElement("table")
    this.selection = new CellSelection(table, () => this.editing?.editor)
    table.setAttribute("aria-label", "Markdown table")
    box.append(table)
    this.model.rows.forEach((line, row) => {
      const tr = table.insertRow()
      for (let col = 0; col < this.model.width; col++) {
        const cell = doc.createElement(row ? "td" : "th")
        const align = this.model.alignment(col)
        cell.style.textAlign = align === "right" ? "end" : align === "center" ? align : "start"
        tr.append(cell)
        this.paintCell(cell, line.values[col] ?? "")
        if (!passive && !view.state.readOnly) this.bind(cell, { row, col })
      }
    })
    if (raw.includes("^[")) numberCellNotes(table)
    if (passive || view.state.readOnly) {
      table.onclick = event => { activateLink(view, event) }
      table.onauxclick = event => { if (event.button === 1) activateLink(view, event) }
      return
    }
    // A single focus boundary lets the native drag cross cell edges.
    table.tabIndex = -1
    table.onkeydown = event => {
      if (event.target !== table) return
      // Shift-click and context clicks can focus the table itself.
      // Tab returns to an existing editor. Escape, arrows and typing
      // must not enter an unrelated cell or edit its inactive caret.
      if (this.editing || !this.area) {
        if (this.editing && event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
          this.editing.editor.focus()
          event.preventDefault()
        }
        if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return
      }
      if (this.key(event, this.current)) event.preventDefault()
    }
    installTools(this.table, {
      action: (command, pos) => this.action(command, pos ?? this.current),
      menu: (event, axis, pos) => this.menu(event, pos, false, axis),
      select: (axis, pos, event) => this.selectAxis(axis, pos, event),
    })
    for (const type of ["copy", "cut", "paste"] as const) {
      box.addEventListener(type, event => clipboardEvent(this.clipboard(), event), true)
    }
    box.addEventListener("focusout", () => queueMicrotask(() => {
      // Top-layer popovers (the color picker and image gallery) can be
      // DOM descendants without matching :focus-within on the table.
      if (!box.isConnected || box.contains(view.root.activeElement) || box.matches(":focus-within") ||
          view.dom.querySelector(".cm-lp-table-menu")) return
      this.selection.deselect()
      this.stopEditing()
    }))
  }
  get rowCount() { return this.model.rows.length }
  get from() { return this.view.posAtDOM(this.box) }
  get to() { return this.from + this.raw.length }
  private cell({ row, col }: Cell) { return this.table.rows[row]?.cells[col] }
  private text({ row, col }: Cell) { return this.model.rows[row].values[col]?.trim() ?? "" }
  private live() {
    return this.box.isConnected && !this.view.state.readOnly &&
      this.view.state.doc.sliceString(this.from, this.to) === this.raw
  }
  private paintCell(cell: HTMLTableCellElement, raw: string) {
    cell.dir = this.view.state.facet(fixedDirection)[0] ?? textFlow(raw)
    const image = this.image
    paint(cell, raw, image && ((node, source) => {
      let controller = this.previews.get(cell)
      if (!controller) {
        controller = new this.box.ownerDocument.defaultView!.AbortController()
        this.previews.set(cell, controller)
      }
      return image(this.view, node, source, controller.signal)
    }), this.html, this.view.state.facet(dragTargets))
  }
  destroy() {
    for (const controller of this.previews.values()) controller.abort()
    this.previews.clear()
    this.closeMenu?.()
    this.drag.cancel?.()
    this.selection.destroy()
    this.editing?.editor.destroy()
    this.editing = undefined
    grids.delete(this.box)
  }

  // A reconfigured preset can replace the menu, parser or host callbacks.
  // Mount a fresh editor with those extensions, then restore its local
  // selection without translating it through escaped Markdown a second time.
  restoreOnReconfigure() {
    const { view, area, current } = this
    const left = this.box.scrollLeft
    const selected = this.box.contains(view.root.activeElement) && this.editing?.editor.state.selection
    if (!left && !selected) return
    const from = this.from, before = view.state
    queueMicrotask(() => {
      if (!view.dom.isConnected || view.state.doc !== before.doc || view.state.selection !== before.selection) return
      const next = visibleGrids(view).find(grid => grid.from === from)
      if (!next || next === this || next.raw !== this.raw) return
      next.box.scrollLeft = left
      const focus = view.root.activeElement
      if (!selected || !next.live() || (focus && focus !== view.dom.ownerDocument.body && !view.hasFocus)) return
      next.restoring = true
      try {
        next.enter(current, null, false)
        next.editing?.editor.dispatch({ selection: selected })
        if (area) next.selection.select(area.anchor, area.head, true)
      } finally { next.restoring = false }
    })
  }

  private stopEditing() {
    const active = this.editing
    if (!active) return
    this.editing = undefined
    active.editor.destroy()
    this.paintCell(this.cell(active.pos), this.text(active.pos))
    if (this.raw.includes("^[")) numberCellNotes(this.table)
  }

  enter(pos: Cell, placement: Placement | null = "all", scroll = true, formatted = false) {
    const cell = this.cell(pos)
    if (!cell || !this.live()) return
    if (this.area && this.pendingAlignment && this.editing) this.editing.entered = false
    this.selection.deselect()
    if (!same(this.editing?.pos, pos)) {
      this.stopEditing()
      this.current = pos
      this.previews.get(cell)?.abort()
      this.previews.delete(cell)
      this.editing = { pos, entered: formatted, editor: startEditing(this.view, cell, pos, cellText(this.text(pos)), placement != null && typeof placement === "object",
        (e, editor) => this.key(e, pos, editor), update => this.sync(pos, update)) }
    }
    // A freshly inserted table already has its parent caret after the
    // opening pipe. Focus the empty header without advancing past padding.
    if (placement == null) this.editing!.editor.focus()
    else place(this.editing!.editor, placement)
    if (scroll) cell.scrollIntoView({ block: "nearest", inline: "nearest" })
  }

  private get autoFormat() {
    if (this.options.formatting !== "obsidian") return false
    // Adding an outer pipe to a borderless table must not absorb a
    // following, unrelated pipe line into the grid.
    const { doc } = this.view.state
    return this.raw.startsWith("|") || doc.sliceString(this.to, this.to + 2) !== "\n|"
  }

  private sync(pos: Cell, update: ViewUpdate) {
    const active = this.editing
    if ((!update.docChanged && !update.selectionSet) || active?.editor !== update.view || !this.live()) return
    const entry = !active.entered
    active.entered = true
    if (this.restoring) return
    const { state } = update
    const before = this.view.state.doc, raw = this.raw, input = active.input
    const auto = this.autoFormat, trim = this.pendingAlignment
    const align = auto && entry && !update.docChanged && (trim || !this.model.aligned())
    let edit: ReturnType<TableModel["editCell"]> | undefined
    if (update.docChanged) {
      const text = state.doc.toString()
      const width = auto ? input ? this.model.rows[pos.row].values[pos.col].length
        : this.model.columnWidths({ left: pos.col, right: pos.col })[0] : 0
      edit = this.model.editCell(raw, pos, text, width)
      active.input = { text, leading: edit.leading }
      this.pendingAlignment = text !== text.trim()
    } else if (align) {
      this.model.align()
      this.pendingAlignment = false
    }
    const offset = (at: number) => this.from + this.model.offset(pos, at, active.input)
    const selection = EditorSelection.create(state.selection.ranges.map(r =>
      EditorSelection.range(offset(r.anchor), offset(r.head))), state.selection.mainIndex)
    const next = edit?.text ?? (align ? this.model.serialize() : raw)
    const userEvent = update.transactions.find(tr => tr.docChanged)?.annotation(Transaction.userEvent)
    if (auto && update.docChanged && next === raw && state.doc.length) {
      // Retyping the selected value is still an edit. Undo should restore
      // that selection even if Tab subsequently extends the table.
      const from = offset(0), to = offset(state.doc.length)
      this.view.dispatch({ changes: { from, to, insert: before.slice(from, to) }, selection, userEvent })
    } else this.commit(next, selection, align ? "align" : "cell", userEvent, edit?.patch)
    // An outer change filter may reject a child edit. Roll back the optimistic
    // model immediately and restore the child after its update completes.
    if (raw !== next && this.view.state.doc === before && this.editing?.editor === update.view) {
      this.raw = raw
      this.model = tableModel(raw)
      active.input = input
      this.pendingAlignment = trim
      queueMicrotask(() => {
        if (this.editing?.editor === update.view && update.view.state.doc === state.doc && this.live()) {
          update.view.setState(update.startState)
          update.view.focus()
        }
      })
    }
  }

  // Keep the child mounted through typing and IME. Implicit reformatting
  // on entry and extending the grid with Tab share the table's history
  // group. Explicit menu actions retain their own undo step.
  private commit(next: string, selection: EditorSelection | undefined,
    kind: "cell" | "align" | "extend" | "command" = "command", userEvent = "input.type", patch?: RowPatch) {
    const raw = this.raw
    if (raw === next) {
      // Explicit navigation (even End at the end of a cell) separates
      // adjacent typing groups in the table editor.
      if (selection && (this.autoFormat || !selection.eq(this.view.state.selection))) this.view.dispatch({ selection })
      return
    }
    const changes = tableEdits(raw, next, this.from, kind === "align" || kind === "extend", patch)
    if (kind === "cell" || kind === "align") this.raw = next
    this.view.dispatch({ changes, selection,
      annotations: kind === "command" ? isolateHistory.of("full") : undefined,
      userEvent: kind === "command" ? "input.table" : kind === "cell" ? userEvent : undefined })
  }

  private change(model: ReturnType<typeof tableModel>, target: Cell, placement: Placement,
    { axis, extend, keepWidths, format }: { axis?: Axis, extend?: boolean, keepWidths?: boolean, format?: RangeFormat } = {}) {
    if (!this.live()) return
    if (this.autoFormat && !format) {
      const removedRow = model.rows.length < this.rowCount && model.width === this.model.width
      model.align(removedRow || keepWidths ? this.model.columnWidths({ left: 0, right: model.width - 1 }) : undefined)
    }
    const start = this.from, next = model.serialize(), scroll = this.box.scrollLeft, top = this.view.scrollDOM.scrollTop
    const row = Math.max(0, Math.min(target.row, model.rows.length - 1))
    const col = Math.max(0, Math.min(target.col, model.width - 1))
    const pos = { row, col }
    const anchor = start + (next ? model.offset(pos, 0) : 0)
    this.selection.deselect()
    this.stopEditing()
    // A formatting command applies the same edits and selections as in
    // Source. Keep padding until the next cell entry. Fall back to the
    // protected model when a delimiter needed an extra space or pipe.
    const direct = format && format.source === next
    if (direct) this.view.dispatch({ changes: format.changes, selection: format.selection, userEvent: "input.type.format",
      annotations: this.autoFormat ? undefined : isolateHistory.of("full") })
    else this.commit(next, EditorSelection.single(anchor), extend && this.autoFormat ? "extend" : "command")
    const active = next && visibleGrids(this.view).find(g => g.from === start)
    if (active) {
      if (active !== this) {
        active.box.scrollLeft = scroll
        // A replacement block has an estimated height until the next
        // measure. Resolve it before the cell dispatches a second selection,
        // or CM may anchor a tall table to the line after the widget.
        if (top) {
          this.view.lineBlockAtHeight(top)
          this.view.scrollDOM.scrollTop = top
        }
      }
      active.pendingAlignment = !!direct
      active.restoring = !!direct
      try { active.enter(pos, placement, axis !== "column", true) }
      finally { active.restoring = false }
    } else this.view.focus()
  }

  private action(command: TableCommand, pos: Cell, selection?: TableSelection, text?: SelectionRange | null) {
    if (!this.live() || isTargetCommand(command) || isImageCommand(command)) return
    if (command === "source") return this.reveal(this.from, this.to)
    if (text && this.textAction(command, pos, text)) return
    if (isFormat(command)) return this.format(selection ?? bounds(pos), command, !!selection)
    if (command === "selectAll" || command === "link" || command === "externalLink" || command === "pastePlain") return
    const model = tableModel(this.raw)
    const { row, col } = pos
    if (command === "copy" || command === "cut" || command === "paste") {
      clipboardCommand(this.clipboard(), command, selection ?? bounds(pos))
      return
    }
    if (command === "clear" || command === "delete") return this.remove(selection ?? bounds(pos), command === "clear")
    if (command === "alignLeft" || command === "alignRight" || command === "alignCenter") {
      const area = this.area, start = this.from
      const { left, right } = selection ?? bounds(pos)
      for (let c = left; c <= right; c++) model.edit(command, row, c)
      // Map the original document selection through the alignment edit.
      if (this.autoFormat) model.align()
      this.stopEditing()
      const next = model.serialize(), ranges = this.view.state.selection
      const keep = this.autoFormat && ranges.ranges.every(r => r.from >= this.from && r.to <= this.from + next.length)
      this.commit(next, keep ? ranges : undefined)
      const grid = visibleGrids(this.view).find(g => g.from === start)
      if (grid && selection) {
        grid.current = area?.anchor ?? { row: selection.top, col: left }
        grid.selection.select(grid.current, area?.head ?? { row: selection.bottom, col: right }, true)
        grid.table.focus({ preventScroll: true })
      }
      return
    }
    this.stopEditing()
    const target = model.edit(command, row, col, (r, c) => this.cell({ row: r, col: c }).textContent ?? "")
    // Sorting keeps the clicked coordinate. Moving or duplicating a
    // row/column follows its destination. Typing inserts before the value.
    this.change(model, command === "ascending" || command === "descending" ? pos : target, 0)
  }

  // A rectangle is a set of Markdown selections. Ignore empty cells and
  // padding, but keep escapes and <br> in the original coordinate space.
  private sourceRanges(area: TableSelection) {
    return sourceRanges(this.view.state.doc, this.from, this.model, area)
  }

  private format(area: TableSelection, command: FormatCommand, keepArea = true) {
    const plan = formatCells(this.view.state, this.from, this.to, this.model, area, command,
      this.editing, this.autoFormat)
    if (plan) this.transform(area, plan.value, keepArea, plan.format)
  }

  private transform(area: TableSelection, transform: (raw: string, row: number, col: number) => string | undefined,
    keepArea = true, format?: RangeFormat) {
    const before = this.view.state.doc
    const model = tableModel(this.raw)
    for (let r = area.top; r <= area.bottom; r++) for (let c = area.left; c <= area.right; c++) {
      const raw = model.rows[r].values[c]?.trim() ?? ""
      const text = transform(raw, r, c)
      if (text !== undefined && text !== raw) model.write(r, c, text)
    }
    if (before !== this.view.state.doc || !this.live()) return
    const start = this.from
    const current = this.area?.bounds === area ? this.area : null
    const anchor = current?.anchor ?? { row: area.top, col: area.left }
    const head = current?.head ?? { row: area.bottom, col: area.right }
    // Formatting replaces the whole value. Keep the existing editor's
    // endpoints on their respective sides, including a reversed range.
    const active = this.editing
    const value = cellText(model.rows[anchor.row].values[anchor.col] ?? "")
    let selection: EditorSelection | undefined
    if (active && same(active.pos, anchor)) {
      const { state } = active.editor, mapped = format?.cell
      selection = mapped && mapped !== "replace" ? mapped :
        !mapped && value === state.doc.toString() ? state.selection :
          state.selection.map(state.changes({ from: 0, to: state.doc.length, insert: value }))
    }
    this.change(model, anchor, selection?.main.anchor ?? Infinity, { format })
    const grid = visibleGrids(this.view).find(g => g.from === start)
    if (grid && selection && grid.editing?.editor.state.doc.toString() === value) {
      grid.restoring = !!format && grid.raw === format.source
      try { grid.editing.editor.dispatch({ selection }) }
      finally { grid.restoring = false }
    }
    if (keepArea) grid?.selection.select(anchor, head, true)
  }

  private textAction(command: TableCommand, pos: Cell, range: SelectionRange) {
    if (!isTextCommand(command)) return false
    this.enter(pos, range.anchor)
    const editor = this.editing!.editor
    editor.dispatch({ selection: EditorSelection.create([range]) })
    return runTextCommand(editor, command, data => {
      const block = parseCells(data)
      if (!block) return false
      if (this.editing?.editor === editor && this.live()) this.paste(pos, block)
      return true
    })
  }

  private remove(area: TableSelection, clear: boolean, backwards = true) {
    const model = tableModel(this.raw)
    const start = this.from
    const { top, bottom, left, right } = area
    const rows = !clear && !left && right === this.model.width - 1
    const columns = !clear && !top && bottom === this.rowCount - 1
    model.remove(area, clear)
    if (rows && (!top || bottom === this.rowCount - 1)) {
      // Deleting an edge row leaves an editable line on that side. Deleting
      // the entire grid leaves only the original surrounding line breaks.
      if (this.autoFormat) model.align(this.model.columnWidths(area))
      const content = model.serialize()
      const next = !content ? "" : top ? content + "\n" : "\n" + content
      this.selection.deselect()
      this.stopEditing()
      this.commit(next, EditorSelection.single(start + (top ? next.length : 0)))
      this.view.focus()
      return
    }
    // Keep the moving end of a reversed selection on its original axis.
    const head = this.area?.bounds === area ? this.area.head : null
    const target = rows ? { row: backwards ? top - 1 : top, col: head?.col ?? right }
      : columns ? { row: head?.row ?? bottom, col: backwards ? left - 1 : left }
      : backwards ? { row: top, col: left } : { row: bottom, col: right }
    this.change(model, target, 0, { keepWidths: clear })
    if (clear) visibleGrids(this.view).find(g => g.from === start)?.selection.select(
      { row: top, col: left }, { row: bottom, col: right }, true)
  }

  private paste(pos: Cell, data: TableData) {
    const model = tableModel(this.raw)
    const rows = Math.max(model.rows.length, pos.row + data.rows.length)
    const columns = Math.max(model.width, pos.col + data.alignment.length)
    if (rows * columns > 100_000 && rows * columns > model.rows.length * model.width) return
    const area = this.area, start = this.from
    this.change(model, model.paste(pos, data), 0)
    if (area) visibleGrids(this.view).find(g => g.from === start)?.selection.select(area.anchor, area.head, true)
  }

  private clipboard() {
    return {
      view: this.view, model: this.model, area: this.area?.bounds, current: this.current,
      editing: !!this.editing, live: () => this.live(),
      paste: (pos: Cell, data: TableData) => this.paste(pos, data),
      cut: (area: TableSelection) => this.remove(area, false),
    }
  }

  private menu(event: MouseEvent, pos: Cell, keyboard = false, axis?: Axis) {
    if (!this.live() || this.options.contextMenu === false) return
    if (!axis && this.area && !inside(this.area.bounds, pos)) this.selection.deselect()
    const before = this.view.state.doc
    const area = axis ? undefined : this.area?.bounds
    const affected = axis ? this.axisBounds(axis, pos) : area
    const editor = !axis && !area && same(this.editing?.pos, pos) ? this.editing?.editor : null
    const onPadding = !!editor && !keyboard && !editor.contentDOM.contains(event.target as Node)
    const block = editor && !onPadding ? blockMenu(editor, keyboard ? undefined : event.target as Element, () => {
      if (before !== this.view.state.doc || !this.live()) return
      if (this.editing?.editor !== editor) {
        this.enter(pos, null)
        this.editing?.editor.dispatch({ selection: editor.state.selection })
      }
      return this.editing?.editor
    }) : undefined
    const offset = editor && !onPadding && !block ? keyboard ? editor.state.selection.main.head : editor.posAtCoords(event) : null
    const value = editor?.state.doc.toString() ?? cellText(this.text(pos))
    const target = editor && offset != null ? textTarget(editor.state, offset) :
      !axis && !editor && !keyboard && !area ? cellTarget(this.view, this.cell(pos), event, value) : null
    const textSelection = editor && !keyboard && !onPadding && !block ? menuSelection(editor) : editor?.state.selection.main ?? null
    const context: TableContext = {
      kind: axis ?? (area ? "selection" : editor ? "text" : "cell"), textSelection,
      trigger: keyboard ? "keyboard" : "pointer", onPadding, target: block?.target.kind === "image" ? block.target : target,
      cellText: value, alignment: this.model.getAlignment(pos.col),
      view: this.view, cell: this.cell(pos), row: pos.row, column: pos.col, rowCount: this.model.rows.length,
      columnCount: this.model.width, text: this.text(pos), selection: area ? { ...area } : null,
      run: command => {
        if (before !== this.view.state.doc || !this.live()) return
        if (isImageCommand(command)) return void runImageCommand(block, command)
        if (!isTargetCommand(command)) {
          if (axis) this.selection.deselect()
          // A grip command acts on one row/column even with an unrelated
          // selection. Only range operations consume the whole stripe.
          const range = isFormat(command) || ["copy","cut","paste","clear","delete"].includes(command)
          return this.action(command, pos, range ? affected : area, textSelection)
        }
        if (!target) return
        if (command === "openLink" || command === "copyUrl") return void runTarget(this.view, command, target, event)
        this.enter(pos, target.from)
        runTarget(this.editing!.editor, command, target, event)
      },
      updateCells: transform => {
        if (before !== this.view.state.doc || !this.live()) return
        this.transform(affected ?? bounds(pos), (raw, row, col) => {
          const value = cellText(raw), next = transform(value, row, col)
          return value === next ? undefined : next
        }, !!affected)
      },
    }
    // Menu checks follow the top-left cell even on a reversed drag.
    const topLeft = area && this.sourceRanges(bounds({ row: area.top, col: area.left }))[0]
    const checked = topLeft ? selectionStyles(this.view.state, topLeft)
      : editor && textSelection && !block ? selectionStyles(editor.state, textSelection)
      : undefined
    this.closeMenu = showMenu(event, context, this.options, keyboard, block?.items, checked) ?? undefined
  }

  private leave(before: boolean) {
    const { state } = this.view
    const number = state.doc.lineAt(before ? this.from : this.to).number + (before ? -1 : 1)
    if (number < 1) return
    this.selection.deselect()
    this.stopEditing()
    if (number > state.doc.lines) {
      // The note ends at the grid. Create a place to type below it.
      this.view.dispatch({ changes: { from: state.doc.length, insert: Text.of(["", ""]) },
        selection: { anchor: state.doc.length + 1 }, scrollIntoView: true,
        annotations: isolateHistory.of("full"), userEvent: "input.table" })
    } else {
      this.view.dispatch({ selection: { anchor: state.doc.line(number).from }, scrollIntoView: true })
    }
    this.view.focus()
  }

  private key(event: KeyboardEvent, pos: Cell, editor?: EditorView): boolean {
    if (event.isComposing || editor?.composing || event.defaultPrevented || !this.live()) return false
    const { key, shiftKey: shift, altKey: alt, metaKey: meta, ctrlKey: ctrl } = event
    const mod = ctrl || meta
    if (editor && !this.area && !mod && !alt &&
        editor.state.facet(inlineKeys).some(uses => uses(editor, shift ? "Shift+" + key : key))) return false
    const { row, col } = pos, { width, rows } = this.model
    if ((key === "ContextMenu" || (key === "F10" && shift)) && this.options.contextMenu !== false) {
      this.menu(keyboardMenuEvent(this.view, this.cell(pos)), pos, true)
      return true
    }
    if (this.area && mod && !alt && !shift && /^[bi/]$/i.test(key)) {
      this.format(this.area.bounds, key === "/" ? "comment" : key.toLowerCase() === "b" ? "bold" : "italic")
      return true
    }
    if (mod && !alt && /^(z|y)$/i.test(key)) {
      const start = this.from
      const backwards = this.view.state.selection.main.head > start
      const changed = (shift || key.toLowerCase() === "y" ? redo : undo)(this.view)
      if (changed) {
        const grid = visibleGrids(this.view).find(g => g.from === start)
        if (!grid?.followSelection(backwards)) this.view.focus()
      }
      return true
    }
    if (key === "Escape" && !mod && !shift && !alt) {
      if (editor) editor.dispatch({ selection: { anchor: editor.state.selection.main.head } })
      else this.enter(pos, 0)
      return true
    }
    if (this.area && (key === "Backspace" || key === "Delete")) {
      this.remove(this.area.bounds, false, key === "Backspace")
      return true
    }
    const primary = /Mac|iP(hone|ad|od)/.test(this.box.ownerDocument.defaultView!.navigator.platform) ? meta : ctrl
    if (key.startsWith("Arrow") && !alt && (!mod || primary && !shift && (key === "ArrowLeft" || key === "ArrowRight"))) {
      return moveArrow(key, shift, pos, editor, this.table, this.selection,
        (target, placement) => this.enter(target, placement), before => this.leave(before))
    }
    if (alt || mod) return false
    if (key === "Enter" && shift && editor) {
      if (editor.state.readOnly) return true
      editor.dispatch(editor.state.replaceSelection("\n"), { userEvent: "input.type", scrollIntoView: true })
      return true
    }
    if (key === "Enter" && !editor && !this.area) {
      this.enter(pos)
      return true
    }
    if (key === "Tab" || key === "Enter") {
      const area = this.area, start = this.from
      const index = row * width + col + (key === "Enter" ? width : shift ? -1 : 1)
      if (index >= 0 && index < rows.length * width) this.enter({ row: Math.floor(index / width), col: index % width })
      else {
        const model = tableModel(this.raw)
        this.change(model, model.edit(index < 0 ? "addRowAbove" : "addRow", row, index < 0 ? width - 1 : index % width), "all", { extend: true })
      }
      // Keyboard focus can move independently of the selected rectangle.
      if (area) visibleGrids(this.view).find(g => g.from === start)?.selection.select(area.anchor, area.head, true)
      return true
    }
    if (!editor && this.area && key.length === 1) {
      const { top, left } = this.area.bounds
      const model = tableModel(this.raw)
      model.remove(this.area.bounds, true)
      model.write(top, left, key)
      this.change(model, { row: top, col: left }, Infinity)
      return true
    }
    return false
  }

  // Restore a parent selection after a history step, a search or a mode switch.
  followSelection(backwards = false) {
    const { state } = this.view, { main } = state.selection
    if (!this.live() || main.from < this.from || main.to > this.to || state.selection.ranges.length !== 1) return false
    const line = state.doc.lineAt(main.head)
    if (main.from < line.from) return false
    const index = line.number - state.doc.lineAt(this.from).number
    const target = this.model.locate(index, main.anchor - line.from, main.head - line.from)
    if (!target) {
      // A pipe or alignment rule has no editable text. Enter from the
      // near side just as for an arrow across the rendered block.
      if (!main.empty) return false
      this.enter({ row: backwards ? this.rowCount - 1 : 0, col: 0 }, backwards ? "lastLine" : 0)
      return true
    }
    // Preserve the original Markdown offsets even inside cell padding,
    // a backslash escape, or <br> until the user actually moves the caret.
    this.restoring = true
    try {
      this.enter(target.pos, null)
      this.editing?.editor.dispatch({ selection: { anchor: target.anchor, head: target.head } })
    } finally {
      this.restoring = false
    }
    return true
  }

  private finishDrag(origin: Cell, down: PointerEvent, boundary?: Range) {
    if (same(this.editing?.pos, origin) || !this.live()) return
    const area = this.area
    const placement = dragPlacement(this.box, this.table, this.view.contentDOM, down, !!area, boundary, this.model)
    if (!placement) return
    this.enter(origin, placement, !area)
    if (area) this.selection.select(area.anchor, area.head, true)
    this.ignoreClick = true
  }

  private bind(cell: HTMLTableCellElement, pos: Cell) {
    cell.oncontextmenu = event => this.menu(event, pos)
    // Let the same inline editor handle a drop as a click or a paste.
    // Moving across cells only changes focus. The note stays untouched
    // until the browser delivers the drop to the destination.
    cell.ondragenter = event => {
      if (event.defaultPrevented || same(this.editing?.pos, pos) || !event.dataTransfer ||
          !event.dataTransfer.types.some(type => type === "text/plain" || type === "text/html")) return
      this.enter(pos, null, false)
    }
    cell.ondragleave = event => {
      const next = event.relatedTarget
      if (same(this.editing?.pos, pos) && !(next instanceof cell.ownerDocument.defaultView!.Node && cell.contains(next))) this.stopEditing()
    }
    cell.onauxclick = event => {
      if (event.button === 1 && !(event.target as Element).closest(".cm-lp-cell-editor")) activateLink(this.view, event)
    }
    cell.onpointerdown = event => {
      if (event.button === 2 && this.area && inside(this.area.bounds, pos) && this.options.contextMenu !== false) event.preventDefault()
      if (event.button !== 0 || !event.isPrimary || event.defaultPrevented) return
      this.ignoreClick = false
      const extend = event.shiftKey && (this.editing || this.area) && !same(this.editing?.pos, pos)
      const origin = extend ? this.area?.anchor ?? this.current : pos
      if (extend) {
        this.selection.select(origin, pos)
        this.ignoreClick = true
      } else this.selection.deselect()
      if (event.pointerType === "touch") return
      let moved = false, boundary: Range | undefined
      // When a press lasts through a paint, Chrome keeps that text
      // caret in light DOM. In a shadow root, user-select:none can
      // displace it as soon as the first rectangle is drawn. Capture
      // only a settled press. Faster drags use the first moving edge.
      const win = cell.ownerDocument.defaultView!
      const frame = !extend && "host" in this.view.root ? win.requestAnimationFrame(() => {
        if (moved) return
        const range = nativeRange(this.box, nativeSelection(this.box))
        if (range?.collapsed && cell.contains(range.startContainer)) boundary = range
      }) : undefined
      this.drag.start(event, pointer => {
        const next = closestCell(this.table, pointer.clientX, pointer.clientY)
        moved = true
        if (same(pos, next)) {
          boundary = undefined
          if (!this.ignoreClick) return
        } else if (!extend && this.area && !same(this.area.head, next) && !boundary && "host" in this.view.root) {
          // In a shadow root Chrome moves a collapsed caret to the next
          // selectable cell whenever a rectangle grows. Preserve the first
          // boundary before the next row or column covers that position.
          const native = nativeSelection(this.box)
          if (native?.rangeCount && native.isCollapsed && this.table.contains(native.anchorNode))
            boundary = native.getRangeAt(0).cloneRange()
        }
        this.ignoreClick = true
        this.selection.select(origin, next)
      }, () => {
        if (!extend && moved) this.finishDrag(origin, event, boundary)
      }, frame == null ? undefined : () => win.cancelAnimationFrame(frame))
    }
    cell.onclick = event => {
      if (event.detail === 4) {
        this.selection.select({ row: 0, col: 0 }, { row: this.model.rows.length - 1, col: this.model.width - 1 }, true)
        return
      }
      if ((event.detail && this.ignoreClick) || (event.target as Element).closest(".cm-lp-cell-editor")) return
      if (activateLink(this.view, event)) return
      // Shift-clicking from another part of the note enters the edge
      // nearest the original selection, regardless of the hit glyph.
      if (event.shiftKey && !this.editing) this.enter(pos, this.view.state.selection.main.anchor < this.from ? 0 : Infinity)
      else this.enter(pos, event.detail ? measurePoint(cell, event) : "all")
    }
  }

  private axisBounds(axis: Axis, pos: Cell) {
    return bounds(pos, axis === "row" ? { row: pos.row, col: this.model.width - 1 }
      : { row: this.rowCount - 1, col: pos.col })
  }

  private selectAxis(axis: Axis, pos: Cell, event?: PointerEvent) {
    const byRow = axis === "row"
    const { bottom, right } = this.axisBounds(axis, pos)
    // A grip starts the cell editor without moving the note's selection.
    this.restoring = true
    try { this.enter(pos, 0) } finally { this.restoring = false }
    this.selection.select(pos, { row: bottom, col: right }, true)
    if (!event) return
    const index = (cell: Cell) => byRow ? cell.row : cell.col
    const src = index(pos)
    const moving = moveGrip(this.table, axis, event, src, byRow ? this.view.scrollDOM : this.box)
    this.drag.start(event, moving.move, () => {
      const dest = moving.destination
      if (dest === src) return
      const model = tableModel(this.raw), start = this.from
      model.move(axis, src, dest)
      const target = byRow ? { row: dest, col: 0 } : { row: 0, col: dest }
      this.change(model, target, 0, { axis })
      const grid = visibleGrids(this.view).find(g => g.from === start)
      if (grid?.raw === model.serialize()) grid.selection.select(target, byRow ?
        { row: dest, col: right } : { row: bottom, col: dest }, true)
    }, moving.clear)
  }
}
