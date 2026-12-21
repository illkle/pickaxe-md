import { countColumn, type Line, type Text } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"

// Lezer may keep lazy text in the same list paragraph even when its
// indentation ends the visible list. Check each intervening row once.
const continuation = new WeakMap<Text, Map<string, { through: number, ended: boolean }>>()
export function continues(doc: Text, parent: Line, line: Line, width: number) {
  if (line.number <= parent.number + 1) return true
  let cache = continuation.get(doc)
  if (!cache) continuation.set(doc, cache = new Map())
  const key = parent.from + "/" + width
  let progress = cache.get(key)
  if (!progress) cache.set(key, progress = { through: parent.number, ended: false })
  while (!progress.ended && progress.through < line.number - 1) {
    const row = doc.line(progress.through + 1)
    if (row.text.trim() && countColumn(/^[ \t]*/.exec(row.text)![0], 4) < width) progress.ended = true
    else progress.through++
  }
  return progress.through >= line.number - 1
}

// Four columns of indentation require a containing list. Lezer may
// still supply a parent after a lazy, unindented paragraph. That parent
// no longer makes a following indented marker part of the list.
function withinMargin(doc: Text, row: Line, node: SyntaxNode, indent: string) {
  const columns = indent.length + 3 * (indent.match(/\t/g)?.length ?? 0)
  if (columns < 4) return true
  for (let p = node.parent; p; p = p.parent) {
    if (p.name !== "ListItem" || p.from >= row.from) continue
    const marker = p.getChild("ListMark")
    if (!marker) continue
    const parent = doc.lineAt(marker.from)
    if (!/^[ \t]*$/.test(parent.text.slice(0, marker.from - parent.from))) continue
    const width = countColumn(parent.text.slice(0, marker.to - parent.from), 4) + 1
    if (columns < width + 4 && continues(doc, parent, row, width)) return true
  }
  return false
}

// A tab after an incomplete four-space group ends the indentation
// token. A second list marker on the same line is ordinary text.
const indent = /^(?:\t|    )* {0,3}$/
export function listStart(doc: Text, marker: SyntaxNode) {
  const row = doc.lineAt(marker.from), before = row.text.slice(0, marker.from - row.from)
  return indent.test(before) && withinMargin(doc, row, marker, before)
}

// Only a single bullet and one space can introduce a heading inside a
// label. Rendered callouts parse the content independently.
export function headingStart(doc: Text, node: SyntaxNode) {
  const row = doc.lineAt(node.from)
  const before = row.text.slice(0, node.from - row.from).replace(/[-*+][ \t]$/, "")
  return indent.test(before) && withinMargin(doc, row, node, before)
}

export function quoteStart(doc: Text, node: SyntaxNode) {
  const row = doc.lineAt(node.from), before = row.text.slice(0, node.from - row.from)
  if (!/^[ \t>]*$/.test(before)) return false
  const leading = before.split(">")[0]
  if (withinMargin(doc, row, node, leading)) return true
  // A tab following spaces occupies four columns for this test even
  // if Lezer has already closed the previous indented child list.
  if (row.number <= 1 || !/ \t/.test(leading)) return false
  const previous = doc.line(row.number - 1)
  const marker = /^[\t ]*(?:[-*+]|\d+[.)])[ \t]/.exec(previous.text)
  return !!marker && countColumn(leading, 4) <= countColumn(marker[0], 4)
}
