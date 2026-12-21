import { Table, type BlockContext, type Element, type MarkdownConfig } from "@lezer/markdown"
import { underline } from "./setext.js"
import { splitTableRow } from "./table-model.js"

type Row = ReturnType<typeof splitTableRow>

function rowNode(cx: BlockContext, row: Row, type: "TableHeader" | "TableRow", end: number) {
  const cells: Element[] = []
  let at = cx.lineStart
  const pipe = () => {
    cells.push(cx.elt("TableDelimiter", at, at + 1))
    at++
  }
  if (row.before) pipe()
  for (const [i, raw] of row.values.entries()) {
    if (i) pipe()
    const value = raw.trim()
    if (value) {
      const start = at + raw.length - raw.trimStart().length
      cells.push(cx.elt("TableCell", start, start + value.length, cx.parser.parseInline(value, start)))
    }
    at += raw.length
  }
  if (row.after) pipe()
  return cx.elt(type, cx.lineStart, end, cells)
}

// GFM accepts a plain paragraph immediately after a table as another row.
// In a live editor this can hide the paragraph inside the last cell. Stop
// at the first line without a separator or with a different leading border.
export const tableSyntax: MarkdownConfig = {
  defineNodes: Table.defineNodes,
  parseBlock: [{
    name: "Table", before: "SetextHeading",
    parse(cx, line) {
      if (cx.parentType().name !== "Document" || !line.text.includes("|")) return false
      const next = cx.peekLine()
      if (!next.includes("|") || !/^[ \t:|-]+$/.test(next)) return false
      const header = splitTableRow(line.text), rule = splitTableRow(next)
      const bordered = !!rule.before
      if (!!rule.after !== bordered || !!header.before !== bordered || !!header.after !== bordered ||
          (bordered ? header.values.includes("") : header.values.length < 2) ||
          !rule.values.every(s => /^:?-+:?$/.test(s.trim()))) return false
      const from = cx.lineStart
      const rows = [rowNode(cx, header, "TableHeader", from + line.text.length)]
      cx.nextLine()
      // A Setext underline wins over a pipe row, even the delimiter.
      if (underline.test(cx.peekLine())) {
        cx.addElement(rows[0])
        return true
      }
      let end = cx.lineStart + next.length
      rows.push(cx.elt("TableDelimiter", cx.lineStart, end))
      while (cx.nextLine()) {
        if (!line.text.includes("|") || line.text.startsWith("|") !== bordered) break
        const row = splitTableRow(line.text)
        if (!bordered) {
          if (row.values.length === 1 && !row.after) break
          // Don't consume a new block or the start of a bordered table.
          if (/^\s*(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|%%|`{3}|~{3}|<[a-z])/i.test(line.text) ||
              row.after && !row.values[0].trim()) break
        }
        if (underline.test(cx.peekLine())) break
        end = cx.lineStart + line.text.length
        rows.push(rowNode(cx, row, "TableRow", end))
      }
      cx.addElement(cx.elt("Table", from, end, rows))
      return true
    },
  }],
}
