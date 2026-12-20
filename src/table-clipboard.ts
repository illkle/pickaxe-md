import { paint } from "./table-cell.js"
import { escapeCell, tableModel, type TableData } from "./table-model.js"

export function markdown(data: TableData) {
  const { rows, alignment } = data
  const widths = alignment.map((_, c) => rows.reduce((width, row) => Math.max(width, row[c].length + 2), 5))
  const pipe = (values: string[]) => "|" + values.join("|") + "|"
  const lines = rows.map(row => pipe(row.map((text, c) => {
    const space = widths[c] - text.length
    const left = alignment[c] === "center" ? Math.floor(space / 2) : alignment[c] === "right" ? space - 1 : 1
    return " ".repeat(left) + text + " ".repeat(space - left)
  })))
  lines.splice(1, 0, pipe(alignment.map((align, c) => {
    const start = align === "left" || align === "center" ? " :" : " "
    const end = align === "right" || align === "center" ? ": " : " "
    return start + "-".repeat(widths[c] - start.length - end.length) + end
  })))
  return lines.join("\n")
}

export function copyCells(clipboard: DataTransfer, data: TableData, doc: Document) {
  const text = markdown(data)
  clipboard.setData("text/plain", text)
  clipboard.setData("text/markdown", text)
  clipboard.setData("obsidian/table", JSON.stringify(data))
  const table = doc.createElement("table")
  const head = table.createTHead(), body = table.createTBody()
  data.rows.forEach((row, r) => {
    const tr = (r ? body : head).insertRow()
    row.forEach((value, col) => {
      const el = doc.createElement(r ? "td" : "th")
      // Build the clipboard HTML from the same safe inline renderer as
      // the cell. Never interpret the source as HTML or copy editor chrome.
      paint(el, value)
      el.replaceChildren(...Array.from(el.firstElementChild!.childNodes))
      for (const elem of Array.from(el.querySelectorAll("*"))) {
        for (const attribute of Array.from(elem.attributes)) elem.removeAttribute(attribute.name)
      }
      const align = data.alignment[col]
      if (align) el.setAttribute("align", align)
      tr.append(el)
    })
  })
  clipboard.setData("text/html", table.outerHTML)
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

// Menu paste has no ClipboardEvent. Read only the formats used by the
// existing paste handlers and support browsers with a text-only clipboard.
export async function readClipboard(doc: Document) {
  const win = doc.defaultView!
  const clipboard = win.navigator.clipboard
  if (!clipboard) return
  const data = new win.DataTransfer()
  if (clipboard.read) {
    const [item] = await clipboard.read()
    if (!item) return
    for (const type of item.types) {
      const mime = type.replace(/^web /, "")
      if (!["text/plain", "text/html", "text/markdown", "text/tab-separated-values", "obsidian/table"].includes(mime)) continue
      data.setData(mime, await (await item.getType(type)).text())
    }
  } else {
    data.setData("text/plain", await clipboard.readText())
  }
  return data
}
