import { Decoration, EditorView, WidgetType, type Command } from "@codemirror/view"
import { Prec, StateEffect, StateField, Text } from "@codemirror/state"
import { Table, parser, Strikethrough } from "@lezer/markdown"
import { redo, undo } from "@codemirror/commands"
import type { SyntaxNode } from "@lezer/common"
import type { CoreFeature } from "./core.js"
import { previewBlocks } from "./preview-blocks.js"
import { setPreviewMode } from "./index.js"
import { tableModel, type TableAction } from "./table-model.js"

const actions: Record<TableAction, string> = {
  addRow: "Add row below", removeRow: "Remove row", up: "Move row up", down: "Move row down",
  addColumn: "Add column right", removeColumn: "Remove column", left: "Move column left", right: "Move column right",
  alignLeft: "Align left", alignCenter: "Align center", alignRight: "Align right",
  ascending: "Sort by column (A to Z)", descending: "Sort by column (Z to A)",
  columnsAscending: "Sort columns ascending", columnsDescending: "Sort columns descending",
}

const inlineParser = parser.configure([Strikethrough, {
  defineNodes: ["CellLink", "CellHighlight"],
  parseInline: [{
    name: "TableInline", before: "Link",
    parse(cx, ch, pos) {
      if (ch !== 33 && ch !== 91 && ch !== 61) return -1
      const match = /^(?:!?\[\[[^\]\n]+\]\]|==[^=\n]+==)/.exec(cx.text.slice(pos - cx.offset))
      if (!match) return -1
      return cx.addElement(cx.elt(ch === 61 ? "CellHighlight" : "CellLink", pos, pos + match[0].length))
    },
  }],
}])
const tags: Record<string, string> = { StrongEmphasis: "b", Emphasis: "i", InlineCode: "code",
  Strikethrough: "s", Link: "u", Image: "u", CellLink: "u", CellHighlight: "mark" }

// Offsets in the editable cell, before the parser's two-character prefix.
const offsets = new WeakMap<Node, number>()
function caretAt(cell: HTMLElement, event: MouseEvent) {
  const pos = cell.ownerDocument.caretPositionFromPoint?.(event.clientX, event.clientY)
  const offset = pos && offsets.get(pos.offsetNode)
  if (pos && offset != null && cell.contains(pos.offsetNode)) return offset + pos.offset
  const rect = cell.getBoundingClientRect()
  return event.clientX < rect.left + rect.width / 2 ? 0 : Infinity
}

function enterCell(cell: HTMLTableCellElement, offset: number) {
  cell.click()
  const input = cell.querySelector("textarea")
  if (!input) return
  const at = Math.min(offset, input.value.length)
  input.setSelectionRange(at, at)
}

function paint(cell: HTMLElement, raw: string) {
  // A prefix keeps a cell starting with "#" or "-" in an inline parsing context.
  const text = "x " + raw.trim().replace(/\\\|/g, "|")
  const doc = cell.ownerDocument
  cell.replaceChildren()
  let removed = 2
  function literal(el: HTMLElement, from: number, to: number) {
    if (from >= to) return
    const node = doc.createTextNode(text.slice(from, to))
    offsets.set(node, from - removed)
    el.append(node)
  }
  function append(el: HTMLElement, node: SyntaxNode) {
    if (node.name === "CellLink") {
      const start = node.from + (text[node.from] === "!" ? 3 : 2)
      const [path, label] = text.slice(start, node.to - 2).split("|")
      if (label && !/^\d+(x\d+)?$/.test(label)) literal(el, start + path.length + 1, node.to - 2)
      else literal(el, start, start + path.length)
      return
    }
    if (node.name === "CellHighlight") {
      literal(el, node.from + 2, node.to - 2)
      return
    }
    let pos = Math.max(2, node.from)
    for (let child = node.firstChild; child; child = child.nextSibling) {
      literal(el, pos, child.from)
      const tag = tags[child.name]
      if (child.name === "HTMLTag" && text.slice(child.from, child.to) === "<br>") {
        el.append(doc.createElement("br"))
        removed += 3
      } else if (tag) {
        const part = doc.createElement(tag)
        append(part, child)
        el.append(part)
      } else if (child.name === "Escape") literal(el, child.from + 1, child.to)
      else if (!/Mark$|^(URL|LinkTitle)$/.test(child.name)) append(el, child)
      pos = child.to
    }
    literal(el, pos, node.to)
  }
  append(cell, inlineParser.parse(text).topNode)
}

class Grid extends WidgetType {
  constructor(readonly raw: string, readonly readOnly: boolean, readonly selected: boolean) { super() }
  eq(other: Grid) { return this.raw === other.raw && this.readOnly === other.readOnly && this.selected === other.selected }
  updateDOM(dom: HTMLElement) {
    // An edit from this very input should never replace it or break composition.
    if (values.get(dom) !== this.raw || dom.dataset.readonly !== String(this.readOnly)) return false
    dom.classList.toggle("cm-lp-table-selected", this.selected)
    return true
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement("div")
    box.className = "cm-lp-table"
    box.classList.toggle("cm-lp-table-selected", this.selected)
    box.dataset.readonly = String(this.readOnly)
    const table = doc.createElement("table")
    table.setAttribute("aria-label", "Markdown table")
    box.append(table)
    let raw = this.raw
    values.set(box, raw)
    const model = tableModel(raw)
    const { rows, width } = model
    let row = 0, col = 0
    const select = doc.createElement("select")
    select.setAttribute("aria-label", "Table actions")
    for (const [value, label] of Object.entries({ "": "Edit table…", ...actions, source: "Edit Markdown" })) {
      const option = doc.createElement("option")
      option.value = value
      option.textContent = label
      select.append(option)
    }
    const toolbar = doc.createElement("div")
    toolbar.className = "cm-lp-table-tools"
    if (!this.readOnly) {
      toolbar.append(select)
      box.append(toolbar)
    }
    function commit(typing: boolean) {
      const from = view.posAtDOM(box)
      const next = model.serialize()
      if (view.state.readOnly || view.state.doc.sliceString(from, from + raw.length) !== raw || next === raw) return from
      let left = 0, right = 0
      while (left < raw.length && raw[left] === next[left]) left++
      while (right < Math.min(next.length, raw.length) - left && raw[raw.length-1-right] === next[next.length-1-right]) right++
      const to = from + raw.length - right
      if (typing) values.set(box, next)
      raw = next
      view.dispatch({ changes: { from: from + left, to, insert: Text.of(next.slice(left, next.length - right).split("\n")) },
        userEvent: typing ? "input.type" : "input.table" })
      return from
    }
    function focus(from: number, r: number, c: number, edit = false) {
      for (const grid of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-lp-table"))) {
        if (view.posAtDOM(grid) !== from) continue
        const target = grid.querySelector("table")?.rows[r]?.cells[c]
        if (edit) target?.click()
        else target?.focus()
      }
    }
    function act(action: string) {
      select.value = ""
      if (action === "source") {
        const from = view.posAtDOM(box)
        view.dispatch({ effects: editSource.of({ from, to: from + raw.length }),
          selection: { anchor: from + 1 }, scrollIntoView: true })
        return view.focus()
      }
      if (!action || view.state.readOnly) return
      const next = model.edit(action as TableAction, row, col)
      focus(commit(false), next.row, next.col)
    }
    select.onchange = () => act(select.value)
    if (!this.readOnly) {
      for (const action of ["addRow", "addColumn"] as const) {
        const button = doc.createElement("button")
        button.type = "button"
        button.setAttribute("aria-label", actions[action])
        button.title = actions[action]
        button.textContent = "+"
        button.className = "cm-lp-" + action
        // Keep the grid still until click, even when a wide editor would shrink on blur.
        button.onmousedown = event => event.preventDefault()
        button.onclick = () => {
          if (action === "addRow") row = rows.length - 1
          else col = width - 1
          act(action)
        }
        toolbar.append(button)
      }
    }
    rows.forEach((line, r) => {
      const tr = table.insertRow()
      for (let c = 0; c < width; c++) {
        const cell = doc.createElement(r ? "td" : "th")
        cell.style.textAlign = model.alignment(c)
        tr.append(cell)
        const display = () => paint(cell, line.values[c] ?? "")
        display()
        if (this.readOnly) continue
        cell.tabIndex = 0
        cell.onfocus = () => { row = r; col = c }
        cell.onmousedown = event => {
          if (!event.button && !cell.querySelector("textarea")) event.preventDefault()
        }
        cell.oncontextmenu = event => {
          if (event.target === cell.querySelector("textarea") || !select.showPicker) return
          cell.focus()
          try { select.showPicker(); event.preventDefault() } catch { /* use the browser menu */ }
        }
        function edit(event?: MouseEvent) {
          if (cell.querySelector("textarea") || view.state.readOnly) return
          const at = event?.detail ? caretAt(cell, event) : undefined
          row = r
          col = c
          const input = doc.createElement("textarea")
          input.wrap = "off"
          input.cols = 1
          input.setAttribute("aria-label", "Row " + (r+1) + ", column " + (c+1))
          input.value = (line.values[c] ?? "").trim().replace(/\\\|/g, "|").replaceAll("<br>", "\n")
          input.rows = input.value.split("\n").length
          const style = doc.defaultView!.getComputedStyle(cell)
          input.style.minWidth = Math.max(1, cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) + "px"
          input.oninput = () => {
            input.rows = input.value.split("\n").length
            model.write(r, c, input.value.replaceAll("\n", "<br>"))
            commit(true)
          }
          input.onblur = display
          cell.replaceChildren(input)
          input.focus()
          if (at == null) input.select()
          else input.setSelectionRange(Math.min(at, input.value.length), Math.min(at, input.value.length))
        }
        cell.onclick = edit
        cell.onkeydown = event => {
          if (event.isComposing) return
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
            event.preventDefault()
            const from = view.posAtDOM(box)
            if (event.shiftKey) redo(view)
            else undo(view)
            focus(from, r, c)
            return
          }
          if (event.key === "Escape" && event.target !== cell) {
            const input = event.target as HTMLTextAreaElement
            input.setSelectionRange(input.selectionEnd, input.selectionEnd)
            event.preventDefault()
            return
          }
          if (event.target === cell) {
            if (event.key === "Enter") { event.preventDefault(); edit() }
            return
          }
          if (event.metaKey || event.ctrlKey || event.altKey || (event.shiftKey && event.key !== "Tab")) return
          if (event.key.startsWith("Arrow")) {
            const input = event.target as HTMLTextAreaElement
            const at = input.selectionStart, text = input.value
            if (at !== input.selectionEnd) return
            let index = r * width + c, offset = at
            if (event.key === "ArrowLeft" && !at) { index--; offset = Infinity }
            else if (event.key === "ArrowRight" && at === text.length) { index++; offset = 0 }
            else if (event.key === "ArrowUp" && !text.slice(0, at).includes("\n")) index -= width
            else if (event.key === "ArrowDown" && !text.slice(at).includes("\n")) {
              index += width
              offset = text.slice(0, at).split("\n").at(-1)!.length
            } else return
            event.preventDefault()
            const target = table.rows[Math.floor(index / width)]?.cells[index % width]
            if (target) enterCell(target, offset)
            else {
              const from = view.posAtDOM(box)
              const anchor = index < 0 ? Math.max(0, from - 1) : Math.min(view.state.doc.length, from + raw.length + 1)
              view.dispatch({ selection: { anchor }, scrollIntoView: true })
              view.focus()
            }
            return
          }
          if (event.key !== "Tab" && event.key !== "Enter") return
          const index = r * width + c + (event.shiftKey ? -1 : 1) * (event.key === "Tab" ? 1 : width)
          if (index < 0) return
          event.preventDefault()
          const dest = Math.floor(index / width)
          if (dest >= rows.length) {
            model.edit("addRow", r, c)
            focus(commit(false), dest, index % width, true)
            return
          }
          table.rows[dest].cells[index % width].click()
        }
      }
    })
    return box
  }
}
const values = new WeakMap<HTMLElement, string>()

// A document selection may pass through any part of the table. Only an
// explicit request to edit Markdown should replace the grid with source.
const editSource = StateEffect.define<{ from: number, to: number }>()
const sourceTable = StateField.define<{ from: number, to: number } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(editSource)) return effect.value
      if (effect.is(setPreviewMode)) return null
    }
    if (!value) return null
    const from = tr.changes.mapPos(value.from, -1), to = tr.changes.mapPos(value.to, 1)
    return tr.newSelection.ranges.some(r => r.head >= from && r.head <= to) ? { from, to } : null
  },
})

const display = previewBlocks("Table", (node, state, ranges) => {
  if (node.parent?.name !== "Document" || state.field(sourceTable)?.from === node.from) return
  const raw = state.doc.sliceString(node.from, node.to)
  const model = tableModel(raw)
  if (!model.width || model.rows.some(row => row.values.length > model.width)) return
  const selected = state.selection.ranges.some(r => r.from <= node.from && r.to >= node.to)
  ranges.push(Decoration.replace({ widget: new Grid(raw, state.readOnly, selected), block: true }).range(node.from, node.to))
})

const navigation = Prec.high(EditorView.domEventHandlers({
  keydown(event, view) {
    const { state } = view
    if (state.readOnly || view.composing || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        event.shiftKey || state.selection.ranges.length !== 1 || !state.selection.main.empty ||
        (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return false
    const up = event.key === "ArrowUp"
    const line = state.doc.lineAt(state.selection.main.head)
    const visual = view.lineBlockAt(line.from)
    if (visual.height > view.defaultLineHeight * 1.5 && line.length) return false
    for (const grid of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-lp-table"))) {
      const from = view.posAtDOM(grid)
      if (up ? line.from !== from + values.get(grid)!.length + 1 : line.to + 1 !== from) continue
      const rows = grid.querySelector("table")!.rows
      enterCell(rows[up ? rows.length - 1 : 0].cells[0], state.selection.main.head - line.from)
      return true
    }
    return false
  },
}))

export const tables: CoreFeature = {
  syntax: Table,
  theme: [sourceTable, display, navigation, EditorView.baseTheme({
    ".cm-lp-table": { overflowX: "auto", paddingBlock: "1em 2em", marginInline: "6px 2px", marginBlockEnd: "-1em", position: "relative", whiteSpace: "normal" },
    ".cm-lp-table table": { borderCollapse: "collapse", color: "inherit", font: "inherit", lineHeight: "1.3", position: "relative", userSelect: "none" },
    ".cm-lp-table-selected table::after": { content: '""', position: "absolute", inset: "-1px",
      pointerEvents: "none", background: "color-mix(in srgb, var(--cm-lp-interactive,#8b5cf6) 10%, transparent)" },
    ".cm-lp-table th": { fontWeight: "600" },
    ".cm-lp-table td, .cm-lp-table th": { minWidth: "4em", padding: "4px 8px",
      border: "1px solid var(--cm-lp-border,#8885)", cursor: "text", overflowWrap: "anywhere", boxSizing: "border-box" },
    ".cm-lp-table :is(td,th):empty::before": { content: "'\u00a0'" },
    ".cm-lp-table u": { color: "var(--cm-lp-accent,#9870ea)" },
    ".cm-lp-table textarea": { fieldSizing: "content", width: "auto", display: "block", resize: "none", overflow: "hidden",
      textAlign: "inherit", font: "inherit", color: "inherit", background: "transparent", border: "0", outline: "none", padding: "0" },
    ".cm-lp-table :is(td,th):focus-within": { outline: "2px solid var(--cm-lp-accent,#9870ea)" },
    ".cm-lp-table-tools": { display: "flex", position: "absolute", bottom: ".15em", alignItems: "center" },
    ".cm-lp-table select": { font: "inherit", fontSize: ".8em", border: "none", padding: ".25em",
      background: "#8881", color: "inherit", borderRadius: "4px" },
    ".cm-lp-table button": { font: "inherit", color: "inherit", background: "#8881", border: 0, borderRadius: "4px", cursor: "pointer", marginInlineStart: ".4em" },
    ".cm-lp-table .cm-lp-addColumn::after": { content: "' →'" },
    ".cm-lp-table .cm-lp-addRow::after": { content: "' ↓'" },
    ".cm-lp-table:not(:hover):not(:focus-within) :is(select,button)": { opacity: "0" },
  })],
  decorate() {},
}

export const insertTable: Command = view => {
  if (view.state.readOnly || view.composing) return false
  const line = view.state.doc.lineAt(view.state.selection.main.head)
  const insert = Text.of([...(line.length ? ["", ""] : []), "|  |  |", "| --- | --- |", "|  |  |", "", ""])
  view.dispatch({ changes: { from: line.to, insert }, selection: { anchor: line.to + insert.length },
    userEvent: "input.table", scrollIntoView: true })
  return true
}
