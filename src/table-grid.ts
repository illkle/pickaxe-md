import { isolateHistory, redo, undo } from "@codemirror/commands"
import { EditorSelection, Text, Transaction, type SelectionRange } from "@codemirror/state"
import { selectionStyles } from "./format-state.js"
import { Direction, EditorView, type ViewUpdate } from "@codemirror/view"
import { inlineKeys, type InlineHTML, type InlineImage } from "./inline-editor.js"
import { blockMenu, isImageCommand, runImageCommand } from "./block-menu.js"
import { activateLink } from "./markers.js"
import { isFormat } from "./format.js"
import { measurePoint, cellFormatter, cellStyles, cellTarget, paint, place, startEditing, type Placement } from "./table-cell.js"
import { isTargetCommand, runTarget, textTarget } from "./menu-target.js"
import { isTextCommand, readClipboard, runTextCommand } from "./text-menu.js"
import { copyCells, markdown, parseCells } from "./table-clipboard.js"
import { labels, showMenu, type TableCommand, type TableContext, type TableOptions } from "./table-menu.js"
import { fixedDirection, textFlow, visualEdge } from "./direction.js"
import { bounds, cellText, tableModel, type Cell, type TableData, type TableSelection } from "./table-model.js"

export const grids = new WeakMap<HTMLElement, TableGrid>()

function same(a: Cell | undefined, b: Cell) { return a?.row === b.row && a.col === b.col }
function inside({ top, bottom, left, right }: TableSelection, { row, col }: Cell) {
  return row >= top && row <= bottom && col >= left && col <= right
}

export function visibleGrids(view: EditorView) {
  return Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-lp-table"), el => grids.get(el)!)
}

export class TableGrid {
  readonly box: HTMLElement
  readonly table: HTMLTableElement
  private model
  private current = { row: 0, col: 0 }
  private editing?: { pos: Cell, editor: EditorView }
  private area?: { anchor: Cell, head: Cell, bounds: TableSelection }
  private cancelDrag?: () => void
  private closeMenu?: () => void
  private ignoreClick = false
  private restoring = false
  private refreshTools?: (pos: Cell) => void
  private readonly previews = new Map<HTMLTableCellElement, AbortController>()
  private readonly lifetime: AbortController
  constructor(readonly view: EditorView, public raw: string, readonly options: TableOptions,
    readonly image: InlineImage | undefined, readonly html: InlineHTML | undefined,
    private readonly reveal: (from: number, to: number) => void) {
    const doc = view.dom.ownerDocument
    this.lifetime = new doc.defaultView!.AbortController()
    const box = this.box = doc.createElement("div")
    grids.set(box, this)
    this.model = tableModel(raw)
    box.className = "cm-lp-table"
    box.dataset.readonly = String(view.state.readOnly)
    const table = this.table = doc.createElement("table")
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
        if (!view.state.readOnly) this.bind(cell, { row, col })
      }
    })
    if (view.state.readOnly) return
    // A single focus boundary lets the native drag cross cell edges.
    table.tabIndex = -1
    table.onkeydown = event => {
      if (event.target === table && this.key(event, this.current)) event.preventDefault()
    }
    this.tools()
    for (const type of ["copy", "cut", "paste"] as const) {
      box.addEventListener(type, event => this.clipboard(event), true)
    }
    box.addEventListener("focusout", () => queueMicrotask(() => {
      // Top-layer popovers (the color picker and image gallery) can be
      // DOM descendants without matching :focus-within on the table.
      if (!box.isConnected || box.contains(view.root.activeElement) || box.matches(":focus-within") ||
          view.dom.querySelector(".cm-lp-table-menu")) return
      this.deselect()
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
    }), this.html)
  }
  destroy() {
    for (const controller of this.previews.values()) controller.abort()
    this.previews.clear()
    this.lifetime.abort()
    this.closeMenu?.()
    this.cancelDrag?.()
    this.editing?.editor.destroy()
    this.editing = undefined
    grids.delete(this.box)
  }

  private stopEditing() {
    const active = this.editing
    if (!active) return
    this.editing = undefined
    active.editor.destroy()
    this.paintCell(this.cell(active.pos), this.text(active.pos))
  }

  enter(pos: Cell, placement: Placement | null = "all") {
    const cell = this.cell(pos)
    if (!cell || !this.live()) return
    this.deselect()
    if (!same(this.editing?.pos, pos)) {
      this.stopEditing()
      this.current = pos
      this.previews.get(cell)?.abort()
      this.previews.delete(cell)
      this.editing = { pos, editor: startEditing(this.view, cell, pos, cellText(this.text(pos)), placement != null && typeof placement === "object",
        (e, editor) => this.key(e, pos, editor), update => this.sync(pos, update)) }
    }
    this.refreshTools?.(pos)
    // A freshly inserted table already has its parent caret after the
    // opening pipe. Focus the empty header without advancing past padding.
    if (placement == null) this.editing!.editor.focus()
    else place(this.editing!.editor, placement)
    cell.scrollIntoView({ block: "nearest", inline: "nearest" })
  }

  private sync(pos: Cell, update: ViewUpdate) {
    if (this.restoring || (!update.docChanged && !update.selectionSet) || this.editing?.editor !== update.view || !this.live()) return
    const { state } = update
    const before = this.view.state.doc, raw = this.raw
    if (update.docChanged) this.model.write(pos.row, pos.col, state.doc.toString())
    const offset = (at: number) => this.from + this.model.offset(pos, at)
    const selection = EditorSelection.create(state.selection.ranges.map(r =>
      EditorSelection.range(offset(r.anchor), offset(r.head))), state.selection.mainIndex)
    const next = update.docChanged ? this.model.serialize() : raw
    this.commit(next, selection, true, update.transactions.find(tr => tr.docChanged)?.annotation(Transaction.userEvent))
    // An outer change filter may reject a child edit. Roll back the optimistic
    // model immediately and restore the child after its update completes.
    if (raw !== next && this.view.state.doc === before && this.editing?.editor === update.view) {
      this.raw = raw
      this.model = tableModel(raw)
      queueMicrotask(() => {
        if (this.editing?.editor === update.view && update.view.state.doc === state.doc && this.live()) {
          update.view.setState(update.startState)
          update.view.focus()
        }
      })
    }
  }

  // Send only the changed slice to the outer editor. Typing keeps the active
  // child mounted (including an in-progress composition) and shares undo history.
  private commit(next: string, selection: EditorSelection | undefined, typing: boolean, userEvent = "input.type") {
    const raw = this.raw
    if (raw === next) {
      if (selection && !selection.eq(this.view.state.selection)) this.view.dispatch({ selection })
      return
    }
    let left = 0, right = 0
    while (left < raw.length && raw[left] === next[left]) left++
    while (right < Math.min(next.length, raw.length) - left && raw[raw.length-1-right] === next[next.length-1-right]) right++
    const from = this.from + left, to = this.to - right
    if (typing) this.raw = next
    this.view.dispatch({ changes: { from, to, insert: Text.of(next.slice(left, next.length - right).split("\n")) },
      selection, annotations: typing ? [] : isolateHistory.of("full"), userEvent: typing ? userEvent : "input.table" })
  }

  private change(model: ReturnType<typeof tableModel>, target: Cell, placement: Placement = "all") {
    if (!this.live()) return
    const start = this.from, next = model.serialize()
    const row = Math.max(0, Math.min(target.row, model.rows.length - 1))
    const col = Math.max(0, Math.min(target.col, model.width - 1))
    const pos = { row, col }
    const anchor = start + (next ? model.offset(pos, 0) : 0)
    this.deselect()
    this.stopEditing()
    this.commit(next, EditorSelection.single(anchor), false)
    const active = next && visibleGrids(this.view).find(g => g.from === start)
    if (active) active.enter(pos, placement)
    else this.view.focus()
  }

  private action(command: TableCommand, pos: Cell, selection?: TableSelection, text?: SelectionRange | null) {
    if (!this.live() || isTargetCommand(command) || isImageCommand(command)) return
    if (command === "source") return this.reveal(this.from, this.to)
    if (text && this.textAction(command, pos, text)) return
    if (isFormat(command)) return this.transform(selection ?? bounds(pos), cellFormatter(command), !!selection)
    if (command === "selectAll" || command === "link" || command === "externalLink" || command === "pastePlain") return
    const model = tableModel(this.raw)
    const { row, col } = pos
    if (command === "copy" || command === "cut" || command === "paste") {
      this.clipboardCommand(command, selection ?? bounds(pos))
      return
    }
    if (command === "clear" || command === "delete") return this.remove(selection ?? bounds(pos), command === "clear")
    if (command === "alignLeft" || command === "alignRight" || command === "alignCenter") {
      const area = this.area, start = this.from
      const { left, right } = selection ?? bounds(pos)
      for (let c = left; c <= right; c++) model.edit(command, row, c)
      // Alignment only changes the separator. Map the original document
      // selection through that edit without selecting the clicked cell.
      this.stopEditing()
      this.commit(model.serialize(), undefined, false)
      const grid = visibleGrids(this.view).find(g => g.from === start)
      if (grid && selection) {
        grid.current = area?.anchor ?? { row: selection.top, col: left }
        grid.select(grid.current, area?.head ?? { row: selection.bottom, col: right }, true)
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

  private transform(area: TableSelection, transform: (raw: string, row: number, col: number) => string | undefined,
    keepArea = true) {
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
      const { state } = active.editor
      selection = value === state.doc.toString() ? state.selection :
        state.selection.map(state.changes({ from: 0, to: state.doc.length, insert: value }))
    }
    this.change(model, anchor, selection?.main.anchor ?? Infinity)
    const grid = visibleGrids(this.view).find(g => g.from === start)
    if (grid && selection && grid.editing?.editor.state.doc.toString() === value)
      grid.editing.editor.dispatch({ selection })
    if (keepArea) grid?.select(anchor, head, true)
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
      const content = model.serialize()
      const next = !content ? "" : top ? content + "\n" : "\n" + content
      this.deselect()
      this.stopEditing()
      this.commit(next, EditorSelection.single(start + (top ? next.length : 0)), false)
      this.view.focus()
      return
    }
    const target = rows ? { row: backwards ? top - 1 : top, col: right }
      : columns ? { row: bottom, col: backwards ? left - 1 : left }
      : backwards ? { row: top, col: left } : { row: bottom, col: right }
    this.change(model, target, 0)
    if (clear) visibleGrids(this.view).find(g => g.from === start)?.select(
      { row: top, col: left }, { row: bottom, col: right }, true)
  }

  private paste(pos: Cell, data: TableData) {
    const model = tableModel(this.raw)
    const rows = Math.max(model.rows.length, pos.row + data.rows.length)
    const columns = Math.max(model.width, pos.col + data.alignment.length)
    if (rows * columns > 100_000 && rows * columns > model.rows.length * model.width) return
    const area = this.area, start = this.from
    this.change(model, model.paste(pos, data), 0)
    if (area) visibleGrids(this.view).find(g => g.from === start)?.select(area.anchor, area.head, true)
  }

  private clipboard(event: ClipboardEvent) {
    const data = event.clipboardData
    if (!data || !this.live()) return
    const area = this.area?.bounds
    if (event.type === "paste") {
      const block = parseCells(data)
      const pos = area ? { row: area.top, col: area.left } : this.current
      if (block) this.paste(pos, block)
      else if (area && !this.editing && data.getData("text/plain")) {
        this.paste(pos, { rows: [[data.getData("text/plain")]], alignment: [null] })
      } else return
    } else {
      if (!area) return
      copyCells(data, this.model.read(area), this.box.ownerDocument)
      if (event.type === "cut") this.remove(area, false)
    }
    event.preventDefault()
    event.stopPropagation()
  }

  private async clipboardCommand(command: "cut" | "copy" | "paste", area: TableSelection) {
    const doc = this.box.ownerDocument
    const clipboard = doc.defaultView?.navigator.clipboard
    const before = this.view.state.doc
    try {
      if (command === "paste") {
        const data = await readClipboard(doc)
        if (!data || !this.live() || before !== this.view.state.doc) return
        const block = parseCells(data), text = data.getData("text/plain")
        if (block || text) this.paste({ row: area.top, col: area.left },
          block ?? { rows: [[text]], alignment: [null] })
      } else {
        // A copy event can transfer all four formats, including obsidian/table.
        if (this.area && doc.execCommand?.("copy")) {
          if (command === "cut") this.remove(area, false)
        } else if (clipboard) {
          await clipboard.writeText(markdown(this.model.read(area)))
          if (command === "cut" && before === this.view.state.doc && this.live()) this.remove(area, false)
        }
      }
    } catch { /* Clipboard permission denied. Leave the source untouched. */ }
  }

  private deselect() {
    if (!this.area) return
    for (const el of Array.from(this.table.querySelectorAll("[aria-selected=true]"))) {
      el.removeAttribute("aria-selected")
      el.removeAttribute("data-edges")
    }
    this.area = undefined
    this.table.classList.remove("cm-lp-has-selection")
  }
  private select(anchor: Cell, head: Cell, force = false) {
    if (!this.cell(head)) return
    this.deselect()
    if (same(anchor, head) && !force) return
    const area = bounds(anchor, head)
    this.area = { anchor, head, bounds: area }
    this.table.classList.add("cm-lp-has-selection")
    for (let row = area.top; row <= area.bottom; row++) for (let col = area.left; col <= area.right; col++) {
      const cell = this.cell({ row, col })
      cell.setAttribute("aria-selected", "true")
      cell.dataset.edges = [row === area.top && "top", row === area.bottom && "bottom",
        col === area.left && "left", col === area.right && "right"].filter(Boolean).join(" ")
    }
  }

  private menu(event: MouseEvent, pos: Cell, keyboard = false) {
    if (!this.live() || this.options.contextMenu === false) return
    if (this.area && !inside(this.area.bounds, pos)) this.deselect()
    const before = this.view.state.doc
    const area = this.area?.bounds
    const editor = !area && same(this.editing?.pos, pos) ? this.editing?.editor : null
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
      !editor && !keyboard && !area ? cellTarget(this.view, this.cell(pos), event, value) : null
    if (editor && !keyboard && !onPadding && !block && editor.state.selection.main.empty) {
      // A context click can target a word. An existing text selection
      // remains intact even when the pointer is over a different word.
      if (offset != null) editor.dispatch({ selection: { anchor: offset } })
    }
    const textSelection = editor?.state.selection.main ?? null
    const context: TableContext = {
      kind: area ? "selection" : editor ? "text" : "cell", textSelection,
      trigger: keyboard ? "keyboard" : "pointer", onPadding, target: block?.target.kind === "image" ? block.target : target,
      cellText: value, alignment: this.model.getAlignment(pos.col),
      view: this.view, cell: this.cell(pos), row: pos.row, column: pos.col, rowCount: this.model.rows.length,
      columnCount: this.model.width, text: this.text(pos), selection: area ? { ...area } : null,
      run: command => {
        if (before !== this.view.state.doc || !this.live()) return
        if (isImageCommand(command)) return void runImageCommand(block, command)
        if (!isTargetCommand(command)) return this.action(command, pos, area, textSelection)
        if (!target) return
        if (command === "openLink" || command === "copyUrl") return void runTarget(this.view, command, target, event)
        this.enter(pos, target.from)
        runTarget(this.editing!.editor, command, target, event)
      },
      updateCells: transform => {
        if (before !== this.view.state.doc || !this.live()) return
        this.transform(area ?? bounds(pos), (raw, row, col) => {
          const value = cellText(raw), next = transform(value, row, col)
          return value === next ? undefined : next
        }, !!area)
      },
    }
    const checked = area ? cellStyles(cellText(this.text({ row: area.top, col: area.left })))
      : editor && !block ? selectionStyles(editor.state)
      : undefined
    this.closeMenu = showMenu(event, context, this.options, keyboard, block?.items, checked) ?? undefined
  }

  private leave(before: boolean) {
    const { state } = this.view
    const number = state.doc.lineAt(before ? this.from : this.to).number + (before ? -1 : 1)
    if (number < 1) return
    this.deselect()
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
      this.menu(new this.box.ownerDocument.defaultView!.MouseEvent("contextmenu", { cancelable: true }), pos, true)
      return true
    }
    if (this.area && mod && !alt && !shift && /^[bi]$/i.test(key)) {
      this.transform(this.area.bounds, cellFormatter(key.toLowerCase() === "b" ? "bold" : "italic"))
      return true
    }
    if (mod && !alt && /^(z|y)$/i.test(key)) {
      const start = this.from
      const changed = (shift || key.toLowerCase() === "y" ? redo : undo)(this.view)
      if (changed) {
        const grid = visibleGrids(this.view).find(g => g.from === start)
        if (!grid?.followSelection()) this.view.focus()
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
      const range = editor?.state.selection.main
      const horizontal = key === "ArrowLeft" || key === "ArrowRight"
      const rtl = editor && range ? editor.textDirectionAt(range.head) === Direction.RTL : this.table.dir === "rtl"
      const backward = horizontal ? (key === "ArrowLeft") !== rtl : key === "ArrowUp"
      const step = backward ? -1 : 1
      if (this.area && !shift) {
        const { top, bottom, left, right } = this.area.bounds
        this.enter(backward ? { row: top, col: left } : { row: bottom, col: right }, backward ? 0 : Infinity)
        return true
      }
      if (!this.area && editor && range) {
        if (editor.state.selection.ranges.length > 1 || (!shift && !range.empty)) return false
        const edge = backward ? 0 : editor.state.doc.length
        if (horizontal ? range.head !== edge : visualEdge(editor, range, !backward).head !== edge) return false
      }
      if (shift) {
        const origin = this.area?.head ?? pos
        const target = { row: origin.row + (horizontal ? 0 : step), col: origin.col + (horizontal ? step : 0) }
        if (this.cell(target)) {
          this.select(this.area?.anchor ?? pos, target)
          this.cell(target).scrollIntoView({ block: "nearest", inline: "nearest" })
        }
        return true
      }
      const index = row * width + col + step * (horizontal ? 1 : width)
      const next = { row: Math.floor(index / width), col: index % width }
      const target = this.cell(next)
      if (!target) this.leave(backward)
      else if (horizontal) {
        // The source determines which cell to enter. The destination's
        // direction determines which edge of its text is nearest.
        const end = (key === "ArrowLeft") !== target.matches(":dir(rtl)")
        this.enter(next, end ? Infinity : 0)
      } else this.enter(next, backward ? "lastLine" : 0)
      return true
    }
    if (alt || mod) return false
    if (key === "Enter" && shift && editor) {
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
        this.change(model, model.edit(index < 0 ? "addRowAbove" : "addRow", row, index < 0 ? width - 1 : index % width))
      }
      // Keyboard focus can move independently of the selected rectangle.
      if (area) visibleGrids(this.view).find(g => g.from === start)?.select(area.anchor, area.head, true)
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

  // Save the visual endpoints before replacing the rendered label. The
  // embedded editor measures them with its own folding and inline styles.
  private finishDrag(origin: Cell) {
    const area = this.area
    if (same(this.editing?.pos, origin) || !this.live()) return
    const selection = this.box.ownerDocument.getSelection()
    if (!area && (!selection || selection.isCollapsed || !this.table.contains(selection.anchorNode))) return
    const rects = selection?.rangeCount && this.table.contains(selection.anchorNode)
      ? selection.getRangeAt(0).getClientRects() : []
    const start = rects[0], end = rects[rects.length - 1]
    const before = area && (area.head.row < origin.row || area.head.row === origin.row && area.head.col < origin.col)
    const rtl = textFlow(selection?.toString() ?? "") === "rtl"
    this.enter(origin, start && end ? {
      x: rtl ? start.right : start.left, y: start.top + start.height / 2,
      end: { x: rtl ? end.left : end.right, y: end.top + end.height / 2 },
    } : before ? 0 : Infinity)
    if (area) this.select(area.anchor, area.head, true)
    this.ignoreClick = true
  }

  private bind(cell: HTMLTableCellElement, pos: Cell) {
    cell.onpointerenter = () => this.refreshTools?.(pos)
    cell.oncontextmenu = event => this.menu(event, pos)
    cell.onauxclick = event => {
      if (event.button === 1 && !(event.target as Element).closest(".cm-lp-cell-editor")) activateLink(this.view, event)
    }
    cell.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary || event.defaultPrevented) return
      this.ignoreClick = false
      const extend = event.shiftKey && (this.editing || this.area) && !same(this.editing?.pos, pos)
      const origin = extend ? this.area?.anchor ?? this.current : pos
      if (extend) {
        event.preventDefault()
        this.select(origin, pos)
        this.ignoreClick = true
      } else this.deselect()
      if (event.pointerType === "touch") return
      let moved = false
      this.drag(event, next => {
        moved = true
        if (same(pos, next) && !this.ignoreClick) return
        this.ignoreClick = true
        this.select(origin, next)
      }, () => {
        if (!extend && moved) this.finishDrag(origin)
      })
    }
    cell.onclick = event => {
      if (event.detail === 4) {
        this.select({ row: 0, col: 0 }, { row: this.model.rows.length - 1, col: this.model.width - 1 }, true)
        return
      }
      if ((event.detail && this.ignoreClick) || (event.target as Element).closest(".cm-lp-cell-editor")) return
      if (activateLink(this.view, event)) return
      this.enter(pos, event.detail ? measurePoint(cell, event) : "all")
    }
  }

  private drag(event: PointerEvent, move: (next: Cell) => void, finish?: () => void) {
    this.cancelDrag?.()
    const doc = this.box.ownerDocument, win = doc.defaultView!
    const drag = new win.AbortController()
    const options = { signal: drag.signal, capture: true }
    this.cancelDrag = () => drag.abort()
    doc.addEventListener("pointermove", e => {
      if (e.pointerId !== event.pointerId) return
      const rect = this.table.getBoundingClientRect()
      const target = (this.view.root.elementFromPoint(
        Math.min(rect.right - 2, Math.max(rect.left + 2, e.clientX)),
        Math.min(rect.bottom - 2, Math.max(rect.top + 2, e.clientY))) as Element | null)?.closest<HTMLTableCellElement>("td,th")
      if (!target || !this.table.contains(target)) return
      move({ row: (target.parentElement as HTMLTableRowElement).rowIndex, col: target.cellIndex })
    }, options)
    doc.addEventListener("pointerup", e => {
      if (e.pointerId !== event.pointerId) return
      drag.abort()
      finish?.()
    }, options)
    doc.addEventListener("pointercancel", this.cancelDrag, options)
    win.addEventListener("blur", this.cancelDrag, { signal: drag.signal })
  }

  private tools() {
    const doc = this.box.ownerDocument
    const wrap = doc.createElement("div")
    wrap.className = "cm-lp-table-body"
    this.box.append(wrap)
    wrap.append(this.table)
    const tools = doc.createElement("div")
    tools.className = "cm-lp-table-tools"
    wrap.append(tools)

    // The compact launcher keeps source access and the additional sort
    // commands available to touch and keyboard users.
    const select = doc.createElement("select")
    select.setAttribute("aria-label", "Table actions")
    for (const [value, label] of Object.entries({ "": "⋯", ...labels })) {
      if (isFormat(value) || ["cut","copy","paste","pastePlain","clear","delete","link","externalLink","selectAll"].includes(value)) continue
      const option = doc.createElement("option")
      option.value = value
      option.textContent = label
      select.append(option)
    }
    select.onchange = () => {
      const action = select.value as TableCommand
      select.value = ""
      if (action) this.action(action, this.current)
    }
    tools.append(select)
    function button(name: string, label: string, text: string) {
      const el = doc.createElement("button")
      el.type = "button"
      el.setAttribute("aria-label", label)
      el.title = label
      el.textContent = text
      el.className = "cm-lp-" + name
      el.onmousedown = e => e.preventDefault()
      tools.append(el)
      return el
    }
    const lastRow = this.model.rows.length - 1, lastCol = this.model.width - 1
    button("addColumn", labels.addColumn, "+").onclick = () => this.action("addColumn", { row: this.current.row, col: lastCol })
    button("addRow", labels.addRow, "+").onclick = () => this.action("addRow", { row: lastRow, col: this.current.col })

    let hover = this.current
    const grip = (axis: "row" | "column") => {
      const byRow = axis === "row"
      const handle = button(axis + "-handle", byRow ? "Select or move row" : "Select or move column", "⠿")
      const choose = (pos: Cell) => {
        const first = byRow ? { row: pos.row, col: 0 } : { row: 0, col: pos.col }
        this.current = first
        this.table.focus({ preventScroll: true })
        this.select(first, byRow ? { row: pos.row, col: lastCol } : { row: lastRow, col: pos.col }, true)
      }
      handle.onpointerdown = event => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        const src = hover
        const index = (cell: Cell) => byRow ? cell.row : cell.col
        let dest = index(src)
        choose(src)
        this.drag(event, next => {
          dest = index(next)
          this.table.querySelector("[data-drop]")?.removeAttribute("data-drop")
          if (dest !== index(src)) {
            const target = byRow ? this.table.rows[dest] : this.table.rows[0].cells[dest]
            target.dataset.drop = byRow ? dest < src.row ? "above" : "below" : dest < src.col ? "before" : "after"
          }
        }, () => {
          this.table.querySelector("[data-drop]")?.removeAttribute("data-drop")
          if (dest === index(src)) return
          const model = tableModel(this.raw)
          model.move(axis, index(src), dest)
          this.change(model, byRow ? { row: dest, col: src.col } : { row: src.row, col: dest })
        })
      }
      handle.onclick = event => { if (!event.detail) choose(hover) }
      handle.oncontextmenu = event => this.menu(event, hover)
      return handle
    }
    const row = grip("row"), column = grip("column")
    this.refreshTools = pos => {
      hover = pos
      const cell = this.cell(pos)
      row.style.top = cell.offsetTop + "px"
      row.style.height = cell.offsetHeight + "px"
      column.style.left = cell.offsetLeft + "px"
      column.style.width = cell.offsetWidth + "px"
    }
    this.table.onpointerleave = e => {
      if (!wrap.contains(e.relatedTarget as Node | null)) this.refreshTools?.(this.current)
    }
    if (doc.defaultView?.ResizeObserver) {
      const observer = new doc.defaultView.ResizeObserver(() => this.refreshTools?.(hover))
      observer.observe(this.table)
      this.lifetime.signal.addEventListener("abort", () => observer.disconnect())
    }
  }
}
