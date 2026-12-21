import type { EditorState } from "@codemirror/state"
import type { SyntaxNode, SyntaxNodeRef, Tree } from "@lezer/common"
import { syntaxTree } from "@codemirror/language"
import { calloutLabel } from "./quote-context.js"
import { canClose, formattingPattern, formattingSpans, type FormattingSpan } from "./inline-runs.js"

// A new quote (including an extra level of nesting) or ATX heading
// starts a separate Lezer block, but can finish emphasis from the
// preceding row. Keep the two editing ranges independent. In particular,
// clearing a style on the second row must never delete the first row.
interface Continuation extends FormattingSpan {
  marker: string
  origin: number
  visualFrom: number
}
const kinds = new Map<string, FormattingSpan["kind"]>([
  ["OpenStrong", "bold"], ["OpenItalic", "italic"], ["OpenStrike", "strikethrough"], ["OpenHighlight", "highlight"],
  ["StrongEmphasis", "bold"], ["Emphasis", "italic"], ["Strikethrough", "strikethrough"], ["Highlight", "highlight"],
])
type Pending = Pick<Continuation, "kind" | "marker" | "origin">
const cache = new WeakMap<Tree, Map<number, Continuation[]>>()
const block = /^(?:Paragraph|Task|ATXHeading[1-6])$/
const margin = /^[ \t]*(?:>|#{1,6}(?: |$)|(?:-|--+[ \t]*|=+[ \t]*)$)/
const none: readonly Continuation[] = []

// An apparent opener in the second block may close an existing style.
// Ignore punctuation owned by links, escapes, code and other inline nodes.
function closingMarker(block: SyntaxNode, offset: number, text: string, kind: FormattingSpan["kind"], symbol: string) {
  for (const match of text.matchAll(formattingPattern())) {
    const size = match[0].length, at = match.index
    if (match[0][0] !== symbol || kind === "bold" && size < 2 || kind === "italic" && size === 2 ||
        !canClose(symbol, size, text[at - 1], text[at + size])) continue
    const from = offset + at
    let node: SyntaxNode | null = block.resolve(from, 1)
    if (node.name.endsWith("Mark") || node.name === "LiteralRun") node = node.parent
    while (node && (node.name === "FormattingRun" || kinds.has(node.name))) node = node.parent
    if (node?.from === block.from && node.name === block.name) return { from, to: from + size }
  }
}

// A marker already consumed by a preceding block cannot start another
// span here. Both formatting commands and preview use this decision.
export function continuesStyle(state: EditorState, node: SyntaxNode) {
  const kind = kinds.get(node.name)
  if (!kind || !node.parent) return false
  return continuedFormatting(state, node.parent).some(p => p.kind === kind && node.from <= p.end)
}

export function inlineSpans(state: EditorState, ref: SyntaxNodeRef) {
  return ref.name === "FormattingRun" ? formattingSpans(ref.node) : continuedFormatting(state, ref)
}

export function continuedFormatting(state: EditorState, ref: SyntaxNodeRef): readonly Continuation[] {
  if (!block.test(ref.name) || !ref.from) return none
  const { doc } = state, row = doc.lineAt(ref.from)
  if (!row.from || !margin.test(row.text)) return none
  const node = ref.node
  const tree = syntaxTree(state)
  let index = cache.get(tree)
  if (!index) cache.set(tree, index = new Map())
  const cached = index.get(node.from)
  if (cached) return cached

  // Only an open span reaching the previous line break can continue.
  // Stop at a blank line or a different block, even if an earlier
  // paragraph contains an unpaired marker.
  const path: { node: SyntaxNode, visualFrom: number, opened: Pending[] }[] = []
  let inherited: readonly Continuation[] = none
  let current = node
  for (;;) {
    let end = doc.lineAt(current.from).from - 1
    let previous: SyntaxNode | null = tree.resolve(end, -1)
    // A structural row between the two runs can carry an open style.
    // Keep self-contained blocks outside the visible formatting.
    let visualFrom = end + 1
    while (end > 0) {
      const row = doc.lineAt(end)
      if (!row.from || !row.text.trim()) break
      if (/^[ \t]*>[ \t>]*$/.test(row.text) || previous.to === end && previous.name.startsWith("SetextHeading") ||
          previous.name === "HeaderMark" && previous.parent?.name.startsWith("Setext")) {
        if (visualFrom === end + 1) visualFrom = row.from
      } else {
        const first = tree.resolve(row.from, 1)
        if (!/^(?:HorizontalRule|HTMLBlock|LinkReference|NoteDefinition)$/.test(first.name) &&
            first.parent?.name !== "LinkReference" && first.parent?.name !== "NoteDefinition") break
      }
      end = row.from - 1
      previous = tree.resolve(end, -1)
    }
    const opened: Pending[] = []
    path.push({ node: current, visualFrom, opened })
    if (previous.to !== end) break
    while (previous && !block.test(previous.name)) {
      const kind = previous.name.startsWith("Open") && kinds.get(previous.name)
      if (kind) {
        const open = previous.firstChild!
        opened.push({ kind, marker: doc.sliceString(open.from, open.to), origin: open.to })
      } else if (previous.name === "FormattingRun") {
        for (const part of formattingSpans(previous)) if (part.open)
          opened.push({ kind: part.kind, marker: doc.sliceString(part.from, part.start), origin: part.start })
      }
      previous = previous.parent
    }
    if (!previous) break
    const saved = index.get(previous.from)
    if (saved) { inherited = saved; break }
    const before = doc.lineAt(previous.from)
    if (!before.from || !margin.test(before.text)) break
    current = previous
  }
  for (let i = path.length - 1; i >= 0; i--) {
    const { node: current, visualFrom, opened } = path[i]
    // Resolving a middle row first or last must give the same result.
    // An apparent opener that closed a style from an earlier block
    // must not reopen that style in the next block.
    const pending: Pending[] = inherited.filter(p => p.open)
    for (const part of opened)
      if (!inherited.some(p => p.kind === part.kind && part.origin - part.marker.length <= p.end))
        pending.push(part)
    const parts: Continuation[] = []
    index.set(current.from, parts)
    inherited = parts
    if (!pending.length) continue
    const row = doc.lineAt(current.from)
    // Strong and italic affect the width of the quote markers too.
    // Their punctuation stays outside the range that reveals the style.
    let from = row.from + /^(?:[ \t]*#{1,6} |[ \t>]*)/.exec(row.text)![0].length
    from += calloutLabel(doc, tree, row, from)?.length ?? 0
    const text = doc.sliceString(from, current.to)
    for (const { kind, marker, origin } of pending) {
      const close = closingMarker(current, from, text, kind, marker[0])
      const end = close?.from ?? current.to
      if (end >= from) parts.push({ from, start: from, end, to: close?.to ?? end, kind, open: !close, marker, origin, visualFrom })
    }
  }
  return index.get(node.from)!
}
