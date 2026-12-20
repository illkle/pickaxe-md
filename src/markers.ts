import { Facet, type EditorState, type Line, type Range } from "@codemirror/state"
import { Decoration } from "@codemirror/view"
import type { SyntaxNodeRef } from "@lezer/common"
import { literalRanges } from "./index.js"

// An optional renderer can occupy a whole line (or hide several lines).
// The first vertical step into it uses Markdown columns, before the
// renderer disappears and ordinary screen coordinates are available.
export const renderedLine = Facet.define<(state: EditorState, line: Line) => boolean>()

// A single enclosing span is the unit of disclosure. Adjacent spans still
// have independent markers, including when there are several carets.
const span = /^(StrongEmphasis|Emphasis|Strikethrough|Highlight|InlineCode|OpenStrong|OpenItalic|OpenBoth|OpenHighlight|OpenStrike|Link|InlineNote)$/
export function touchesInline(node: SyntaxNodeRef, state: EditorState, at = node.from) {
  let outer = node.node
  while (outer.parent && span.test(outer.parent.name)) outer = outer.parent
  const line = state.doc.lineAt(at)
  let from = Math.max(line.from, outer.from)
  if (from > line.from && outer.parent?.parent?.name === "ListItem" &&
      /^\s*\d+[.)] $/.test(line.text.slice(0, from - line.from))) from = line.from
  let to = Math.min(line.to, outer.to)
  // Embedded HTML has its own editing surface. Its edges split the
  // surrounding formatting into independently revealed pieces.
  for (const set of state.facet(literalRanges)) {
    set.between(from, to, (a, b) => {
      if (b <= at) from = Math.max(from, b)
      else if (a >= at) to = Math.min(to, a)
    })
  }
  return state.selection.ranges.some(r => r.from <= to && r.to >= from)
}

export function conceal(ranges: Range<Decoration>[], from: number, start: number, end: number, to: number) {
  const hidden = Decoration.replace({ previewPair: { from, start, end, to } })
  if (from < start) ranges.push(hidden.range(from, start))
  if (end < to) ranges.push(hidden.range(end, to))
}
