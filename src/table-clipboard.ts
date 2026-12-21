import type { EditorView } from "@codemirror/view"
import { readClipboard } from "./text-menu.js"
import { numberCellNotes, portableText } from "./rendered-text.js"
import { paint } from "./table-cell.js"
import { escapeCell, markdown, tableModel, type TableData, type TableModel, type TableSelection, type Cell } from "./table-model.js"

export { markdown } from "./table-model.js"

export function copyCells(clipboard: DataTransfer, data: TableData, doc: Document, widths: readonly number[]) {
  const text = markdown(data, widths)
  clipboard.setData("text/plain", text)
  clipboard.setData("text/markdown", text)
  clipboard.setData("obsidian/table", JSON.stringify(data))
  clipboard.setData("text/html", tableHTML(data, doc).outerHTML)
}

export function tableHTML(data: TableData, doc: Document) {
  const table = doc.createElement("table")
  const head = table.createTHead(), body = table.createTBody()
  let note = 0
  data.rows.forEach((row, r) => {
    const tr = (r ? body : head).insertRow()
    row.forEach((value, col) => {
      const el = doc.createElement(r ? "td" : "th")
      // Build the clipboard HTML from the same safe inline renderer as
      // the cell. Never interpret the source as HTML or copy editor chrome.
      paint(el, value)
      if (value.includes("^[")) note = numberCellNotes(el, note)
      el.replaceChildren(...Array.from(el.firstElementChild!.childNodes))
      portableText(el)
      const align = data.alignment[col]
      if (align) el.setAttribute("align", align)
      tr.append(el)
    })
  })
  return table
}

function validate(data: TableData): boolean {
  const { rows, alignment } = data
  return Array.isArray(rows) && rows.length > 0 && Array.isArray(alignment) && alignment.length > 0 &&
    rows.length * alignment.length <= 100_000 && alignment.every(a => [null, "left", "center", "right"].includes(a)) &&
    rows.every(row => Array.isArray(row) && row.length === alignment.length && row.every(value => typeof value === "string"))
}

export function parseCells(clipboard: DataTransfer): TableData | undefined {
  const encoded = clipboard.getData("obsidian/table")
  if (encoded) {
    try {
      const data = JSON.parse(encoded)
      if (validate(data)) return data
    } catch { /* try the portable representation */ }
  }
  // Ordinary Markdown and tab-delimited text belong to the active editor.
  // Only an explicit tabular clipboard format should overwrite other cells.
  const tsv = clipboard.getData("text/tab-separated-values")
  if (tsv) return parseText(tsv)
}

export function parseText(text: string): TableData | undefined {
  const raw = text.replace(/\r\n?/g, "\n").replace(/\n$/, "")
  const lines = raw.split("\n")
  if (lines[0].includes("|") && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[1] ?? "") &&
      lines.every(line => line.includes("|"))) {
    const model = tableModel(raw)
    if (model.width && model.rows.length * model.width <= 100_000 && model.rows.every(row => row.values.length === model.width))
      return model.read({ top: 0, left: 0, bottom: model.rows.length - 1, right: model.width - 1 })
  }
  if (raw.includes("\t")) {
    const rows = lines.map(line => line.split("\t").map(escapeCell))
    const data = { rows, alignment: rows[0].map(() => null) }
    if (validate(data)) return data
  }
}

interface ClipboardGrid {
  view: EditorView
  model: TableModel
  area?: TableSelection
  current: Cell
  editing: boolean
  live(): boolean
  paste(pos: Cell, data: TableData): void
  cut(area: TableSelection): void
}

export function clipboardEvent(grid: ClipboardGrid, event: ClipboardEvent) {
  const data = event.clipboardData
  if (!data || !grid.live()) return
  const area = grid.area
  if (event.type === "paste") {
    const block = parseCells(data)
    const pos = area ? { row: area.top, col: area.left } : grid.current
    if (block) grid.paste(pos, block)
    else if (area && !grid.editing && data.getData("text/plain")) {
      grid.paste(pos, { rows: [[data.getData("text/plain")]], alignment: [null] })
    } else return
  } else {
    if (!area) return
    copyCells(data, grid.model.read(area), grid.view.dom.ownerDocument, grid.model.columnWidths(area))
    if (event.type === "cut") grid.cut(area)
  }
  event.preventDefault()
  event.stopPropagation()
}

export async function clipboardCommand(grid: ClipboardGrid, command: "cut" | "copy" | "paste", area: TableSelection) {
  const doc = grid.view.dom.ownerDocument
  const clipboard = doc.defaultView?.navigator.clipboard
  const before = grid.view.state.doc
  try {
    if (command === "paste") {
      const data = await readClipboard(doc)
      if (!data || !grid.live() || before !== grid.view.state.doc) return
      const block = parseCells(data), text = data.getData("text/plain")
      if (block || text) grid.paste({ row: area.top, col: area.left },
        block ?? { rows: [[text]], alignment: [null] })
    } else {
      // A copy event can transfer all four formats, including obsidian/table.
      if (grid.area && doc.execCommand?.("copy")) {
        if (command === "cut") grid.cut(area)
      } else if (clipboard) {
        await clipboard.writeText(markdown(grid.model.read(area), grid.model.columnWidths(area)))
        if (command === "cut" && before === grid.view.state.doc && grid.live()) grid.cut(area)
      }
    }
  } catch { /* Clipboard permission denied. Leave the source untouched. */ }
}
