import { countColumn, type Line, type Text } from "@codemirror/state"
import { NodeWeakMap, type SyntaxNode, type Tree } from "@lezer/common"

// The first row after indented code resets %% comment styling. A
// closing marker on that row still belongs to the comment.
export function commentStart(tree: Tree, row: Line, from: number, to: number) {
  if (row.from <= from) return from
  const last = tree.resolve(row.from - 1, -1)
  const code = last.name === "CodeText" ? last.parent : last
  if (code?.name !== "CodeBlock" || code.to !== row.from - 1) return row.from
  if (row.to < to) return row.to
  return row.text.slice(0, to - row.from).endsWith("%%") ? to - 2 : to
}

// Lezer may keep lazy text in the same list paragraph even when its
// indentation ends the visible list. Check each intervening row once.
const continuation = new NodeWeakMap<{ width: number, through: number, ended: boolean }>()
export function continues(doc: Text, parent: Line, line: Line, width: number, item: SyntaxNode) {
  // Offsets are relative to the list item so a reused syntax node
  // remains valid after an insertion higher up in the document.
  const before = line.number - parent.number - 1
  if (before <= 0) return true
  let progress = continuation.get(item)
  if (!progress || progress.width !== width)
    continuation.set(item, progress = { width, through: 0, ended: false })
  while (!progress.ended && progress.through < before) {
    const row = doc.line(parent.number + progress.through + 1)
    if (row.text.trim() && countColumn(/^[ \t]*/.exec(row.text)![0], 4) < width) {
      // Literal lines inside an HTML comment do not outdent the item.
      const first = item.resolve(row.from, 1)
      if (first.name !== "Comment" || first.from >= row.from) {
        progress.ended = true
        break
      }
    }
    progress.through++
  }
  return progress.through >= before
}

// Structural indentation counts a tab as four columns even when a
// proportional space precedes it.
export function indentColumns(indent: string) {
  return indent.length + 3 * (indent.match(/\t/g)?.length ?? 0)
}

// Four columns of indentation require a containing list. Lezer may
// still supply a parent after a lazy, unindented paragraph. That parent
// no longer makes a following indented marker part of the list.
function withinMargin(doc: Text, row: Line, node: SyntaxNode, indent: string) {
  const columns = indentColumns(indent)
  if (columns < 4) return true
  for (let p = node.parent; p; p = p.parent) {
    if (p.name !== "ListItem" || p.from >= row.from) continue
    const marker = p.getChild("ListMark")
    if (!marker) continue
    const parent = doc.lineAt(marker.from)
    if (!/^[ \t]*$/.test(parent.text.slice(0, marker.from - parent.from))) continue
    const width = countColumn(parent.text.slice(0, marker.to - parent.from), 4) + 1
    if (columns < width + 4 && continues(doc, parent, row, width, p)) return true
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
  const parent = node.parent?.parent?.name
  if (parent === "NoteDefinition" || parent === "LinkReference" || withinMargin(doc, row, node, leading)) return true
  // A tab following spaces occupies four columns for this test even
  // if Lezer has already closed the previous indented child list.
  if (row.number <= 1 || !/ \t/.test(leading)) return false
  const previous = doc.line(row.number - 1)
  const marker = /^[\t ]*(?:[-*+]|\d+[.)])[ \t]/.exec(previous.text)
  return !!marker && countColumn(leading, 4) <= countColumn(marker[0], 4)
}
