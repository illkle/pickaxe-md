import type { BlockContext, Line } from "@lezer/markdown"

// An outdent ends a list level even when the paragraph still accepts
// inline Markdown from the previous row. Track the smallest surviving
// margin until the next marker. Ordinary prose and %% comments both
// participate, while literal rows of code and HTML don't.
const margins = new WeakMap<BlockContext, number>()

export function listMargin(cx: BlockContext, line: Line) {
  const previous = margins.get(cx)
  if (cx.parentType().name === "Document") margins.delete(cx)
  else if (cx.parentType().name === "ListItem" && line.text.slice(0, line.pos).trim())
    margins.set(cx, line.baseIndent)
  return previous
}

export function outdent(cx: BlockContext, line: Line) {
  if (line.pos < line.text.length && line.baseIndent < (margins.get(cx) ?? 0)) margins.set(cx, line.baseIndent)
}

export function listParagraph(cx: BlockContext) {
  if (!margins.has(cx)) return null
  return {
    nextLine(cx: BlockContext, line: Line) { outdent(cx, line); return false },
    finish: () => false,
  }
}
