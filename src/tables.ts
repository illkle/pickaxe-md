import { Decoration, EditorView, WidgetType, type Command } from "@codemirror/view"
import { Text } from "@codemirror/state"
import { Table, parser, Strikethrough } from "@lezer/markdown"
import { redo, undo } from "@codemirror/commands"
import type { SyntaxNode } from "@lezer/common"
import type { CoreFeature } from "./core.js"
import { previewBlocks, reveal } from "./preview-blocks.js"
import { tableModel, type TableAction } from "./table-model.js"

const actions: Record<TableAction, string> = {
  addRow: "Add row below", removeRow: "Remove row", up: "Move row up", down: "Move row down",
  addColumn: "Add column right", removeColumn: "Remove column", left: "Move column left", right: "Move column right",
  alignLeft: "Align left", alignCenter: "Align center", alignRight: "Align right",
  ascending: "Sort rows ascending", descending: "Sort rows descending",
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

function paint(cell: HTMLElement, raw: string) {
  // A prefix keeps a cell starting with "#" or "-" in an inline parsing context.
  const text = "x " + raw.trim().replace(/\\\|/g, "|")
  const doc = cell.ownerDocument
  cell.replaceChildren()
  function append(el: HTMLElement, node: SyntaxNode) {
    if (node.name === "CellLink") {
      const [path, label] = text.slice(node.from, node.to - 2).replace(/^!?\[\[/, "").split("|")
      el.textContent = label && !/^\d+(x\d+)?$/.test(label) ? label : path
      return
    }
    if (node.name === "CellHighlight") {
      el.textContent = text.slice(node.from + 2, node.to - 2)
      return
    }
    let pos = Math.max(2, node.from)
    for (let child = node.firstChild; child; child = child.nextSibling) {
      el.append(text.slice(pos, child.from))
      const tag = tags[child.name]
      if (tag) {
        const part = doc.createElement(tag)
        append(part, child)
        el.append(part)
      } else if (child.name === "Escape") el.append(text.slice(child.from + 1, child.to))
      else if (!/Mark$|^(URL|LinkTitle)$/.test(child.name)) append(el, child)
      pos = child.to
    }
    if (pos < node.to) el.append(text.slice(pos, node.to))
  }
  append(cell, inlineParser.parse(text).topNode)
}

class Grid extends WidgetType {
  constructor(readonly raw: string, readonly readOnly: boolean) { super() }
  eq(other: Grid) { return this.raw === other.raw && this.readOnly === other.readOnly }
  updateDOM(dom: HTMLElement) {
    // An edit from this very input should never replace it or break composition.
    return values.get(dom) === this.raw && dom.dataset.readonly === String(this.readOnly)
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement("div")
    box.className = "cm-lp-table"
    box.dataset.readonly = String(this.readOnly)
    const table = doc.createElement("table")
    table.setAttribute("aria-label", "Markdown table")
    box.append(table)
    let raw = this.raw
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
    if (!this.readOnly) box.append(select)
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
    select.onchange = () => {
      const action = select.value
      select.value = ""
      if (action === "source") return reveal(view, box)
      if (!action || view.state.readOnly) return
      const next = model.edit(action as TableAction, row, col)
      focus(commit(false), next.row, next.col)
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
        function edit() {
          if (cell.querySelector("input") || view.state.readOnly) return
          row = r
          col = c
          const input = doc.createElement("input")
          input.setAttribute("aria-label", "Row " + (r+1) + ", column " + (c+1))
          input.value = (line.values[c] ?? "").trim()
          input.style.width = Math.max(60, cell.offsetWidth - 16) + "px"
          input.oninput = () => {
            model.write(r, c, input.value)
            commit(true)
          }
          input.onblur = display
          cell.replaceChildren(input)
          input.focus()
          input.select()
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
          if (event.key === "Escape") { event.preventDefault(); cell.focus(); return }
          if (event.target === cell) {
            if (event.key === "Enter") { event.preventDefault(); edit() }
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

const display = previewBlocks("Table", (node, state, ranges) => {
  if (node.parent?.name !== "Document" || state.selection.ranges.some(r => r.from < node.to && r.to > node.from)) return
  const raw = state.doc.sliceString(node.from, node.to)
  const model = tableModel(raw)
  if (!model.width || model.rows.some(row => row.values.length > model.width)) return
  ranges.push(Decoration.replace({ widget: new Grid(raw, state.readOnly), block: true }).range(node.from, node.to))
})

export const tables: CoreFeature = {
  syntax: Table,
  theme: [display, EditorView.baseTheme({
    ".cm-lp-table": { overflowX: "auto", paddingBlock: "1em", whiteSpace: "normal" },
    ".cm-lp-table table": { borderCollapse: "collapse", color: "inherit", font: "inherit" },
    ".cm-lp-table td, .cm-lp-table th": { minWidth: "4em", padding: ".18em .5em",
      border: "1px solid var(--cm-lp-border,#8885)", cursor: "text", overflowWrap: "anywhere", boxSizing: "border-box" },
    ".cm-lp-table u": { color: "var(--cm-lp-accent,#9870ea)" },
    ".cm-lp-table input": { font: "inherit", color: "inherit", background: "transparent", border: "0", outline: "none", padding: "0" },
    ".cm-lp-table :is(td,th):focus-within": { outline: "2px solid var(--cm-lp-accent,#9870ea)" },
    ".cm-lp-table select": { font: "inherit", fontSize: ".8em", marginTop: ".5em", border: "none", padding: ".25em",
      background: "#8881", color: "inherit", borderRadius: "4px" },
    ".cm-lp-table:not(:hover):not(:focus-within) select": { opacity: "0" },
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
