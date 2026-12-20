import { Facet, type EditorState, type Line, type Range } from "@codemirror/state"
import { Decoration } from "@codemirror/view"
import type { SyntaxNodeRef } from "@lezer/common"

// An optional renderer can occupy a whole line (or hide several lines).
// The first vertical step into it uses Markdown columns, before the
// renderer disappears and ordinary screen coordinates are available.
export const renderedLine = Facet.define<(state: EditorState, line: Line) => boolean>()

// A single enclosing span is the unit of disclosure. Adjacent spans still
// have independent markers, including when there are several carets.
const span = /^(StrongEmphasis|Emphasis|Strikethrough|Highlight|InlineCode|Link|InlineNote)$/
export function touchesInline(node: SyntaxNodeRef, state: EditorState) {
  let outer = node.node
  while (outer.parent && span.test(outer.parent.name)) outer = outer.parent
  return state.selection.ranges.some(r => r.from <= outer.to && r.to >= outer.from)
}

export function conceal(ranges: Range<Decoration>[], from: number, start: number, end: number, to: number) {
  const hidden = Decoration.replace({ previewPair: { from, start, end, to } })
  if (from < start) ranges.push(hidden.range(from, start))
  if (end < to) ranges.push(hidden.range(end, to))
}
