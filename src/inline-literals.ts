import type { SyntaxNode } from "@lezer/common"
import { syntaxTree } from "@codemirror/language"
import type { EditorState, Range } from "@codemirror/state"
import type { Decoration } from "@codemirror/view"
import { literalRanges } from "./index.js"

function emphasis(node: SyntaxNode) {
  switch (node.name) {
    case "Emphasis": case "OpenItalic": return "italic"
    case "StrongEmphasis": case "OpenStrong": return "bold"
  }
}

// In *one _two_ three* the underscores remain literal punctuation. The
// preview, the current style and destructive commands must agree on this.
export function literalInline(node: SyntaxNode) {
  // Quoted text only accepts single-backtick spans. A block fence is
  // a different node and remains available to the code block feature.
  if ((node.name === "InlineCode" || node.name === "OpenCode") && node.firstChild!.to > node.from + 1) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.name === "Blockquote") return true
    }
  }
  if (node.name === "Hashtag") return node.parent?.name === "InlineComment" && node.parent.from + 2 === node.from
  const style = emphasis(node)
  if (!style) return false
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (emphasis(parent) === style) return true
  }
  return false
}

// Renderers, comments and angle-bracket destinations interrupt the
// surrounding style. Draw the same pieces that a command can edit.
export function styledParts(state: EditorState, from: number, to: number, emit: (a: number, b: number) => void, trimIndent = false) {
  if (from >= to) return
  const gaps: { from: number, to: number }[] = []
  for (const set of state.facet(literalRanges))
    set.between(from, to, (a, b) => { if (b > from && a < to) gaps.push({ from: a, to: b }) })
  const raw = state.doc.sliceString(from, to)
  // The indentation keeps its ordinary width between styled lines.
  // Formatting commands still see one continuous source range.
  if (trimIndent && raw.includes("\n")) {
    for (const match of raw.matchAll(/\n[ \t]+/g))
      gaps.push({ from: from + match.index, to: from + match.index + match[0].length })
  }
  if (raw.includes("<"))
    syntaxTree(state).iterate({ from, to, enter(node) {
      if (node.name === "Comment") gaps.push({ from: node.from, to: node.to })
      if (node.name === "Autolink" && /:\/\/|@/.test(state.doc.sliceString(node.from, node.to)))
        gaps.push({ from: node.from + 1, to: node.to - 1 })
    } })
  if (gaps.length > 1) gaps.sort((a, b) => a.from - b.from)
  for (const gap of gaps) {
    if (gap.from > from) emit(from, Math.min(gap.from, to))
    from = Math.max(from, gap.to)
    if (from >= to) return
  }
  emit(from, to)
}

export function markStyled(state: EditorState, ranges: Range<Decoration>[], mark: Decoration, from: number, to: number) {
  styledParts(state, from, to, (a, b) => ranges.push(mark.range(a, b)), true)
}
