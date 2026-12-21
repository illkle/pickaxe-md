import type { Line, Text } from "@codemirror/state"
import type { SyntaxNode, Tree } from "@lezer/common"
import { quoteStart } from "./line-context.js"

interface QuoteLine {
  /** Markdown offset of the first marker of the outer quote. */
  start: number
  /** Number of rails shown on this line and inherited by the next. */
  depth: number
  next: number
}

const none: QuoteLine = { start: -1, depth: 0, next: 0 }
const contexts = new WeakMap<Tree, Map<number, QuoteLine>>()

function advance(doc: Text, tree: Tree, row: Line, previous: QuoteLine): QuoteLine {
  const { text } = row
  if (!text.trim()) return none
  const prefix = /^[ \t>]+/.exec(text)?.[0]
  if (prefix?.includes(">")) {
    const pos = row.from + text.indexOf(">")
    const marker = tree.resolve(pos, 1)
    if (marker.name === "QuoteMark" && marker.parent?.name !== "HTMLBlock" && quoteStart(doc, marker)) {
      // Only explicit markers change nesting. Lezer may keep a deeper
      // block open when the next line has fewer markers.
      const depth = prefix.split(">").length - 1
      // After an indented list or heading, an explicit quote resumes
      // the block. A new callout marker starts a separate editing unit.
      const resume = previous.next || previous.depth && !/^> ?\[![^\]]+\][+-]?(?:[ \t]|$)/.test(text.slice(pos - row.from))
      return { start: resume ? previous.start : pos, depth, next: depth }
    }
  }
  if (!previous.next) return none
  // A line entirely owned by an HTML element has no rail. The quote
  // resumes when the HTML ends, unless a blank line interrupted it.
  for (let n: SyntaxNode | null = tree.resolve(row.to, -1); n; n = n.parent) {
    const block = n.name === "HTMLBlock" && n.from <= row.from && doc.sliceString(n.from, n.from + 2) !== "</"
    const tag = n.name === "HTMLTag" && text.startsWith("<") && !text.startsWith("</") &&
      tree.resolve(row.from, 1).name === "HTMLTag" && !/<\/[\w-]+>[^<]+</.test(text)
    if (block || tag)
      return { start: previous.start, depth: 0, next: previous.next }
    if (n.name === "FencedCode" && n.from <= row.from + 3 && n.from >= row.from) return none
  }
  // An unindented heading or item interrupts lazy prose. When its
  // marker is indented, the previous rail survives on the first line.
  if (/^ {0,3}(?:`{3,}|~{3,})/.test(text)) return none
  if (/^ {0,3}(?:(?:[-+*]|\d+[.)])[ \t]|#{1,6}(?:[ \t]|$))/.test(text) &&
      !/^ {0,3}([-*])(?:[ \t]*\1){2,}[ \t]*$/.test(text))
    return text.startsWith(" ") ? { start: previous.start, depth: previous.next, next: 0 } : none
  return previous.depth === previous.next ? previous : { ...previous, depth: previous.next }
}

// Cache neighboring lines for a single parse. A quote may continue
// past Lezer's Blockquote after a heading, fence, or HTML block.
export function quoteLine(doc: Text, tree: Tree, line: Line): QuoteLine {
  let index = contexts.get(tree)
  if (!index) contexts.set(tree, index = new Map())
  const known = index.get(line.number)
  if (known) return known
  let first = line.number
  while (first > 1 && !index.has(first - 1) && doc.line(first - 1).text.trim()) first--
  let current = index.get(first - 1) ?? none
  for (let i = first; i <= line.number; i++) {
    current = advance(doc, tree, i === line.number ? line : doc.line(i), current)
    index.set(i, current)
  }
  return current
}

export function quoteDepth(doc: Text, tree: Tree, line: Line) {
  return quoteLine(doc, tree, line).depth
}

// The first quote marker may introduce a callout, as can an additional
// level on the same line. A second label at the outer level is prose.
export function calloutLabel(doc: Text, tree: Tree, row: Line, pos: number) {
  const offset = pos - row.from
  if (row.text[offset] !== "[" || row.text[offset + 1] !== "!") return
  const prefix = row.text.slice(0, offset)
  if (!/^[ \t>]*>[ \t]*$/.test(prefix)) return
  const quote = quoteLine(doc, tree, row)
  if (quote.depth <= 1 && quote.start !== row.from + prefix.indexOf(">")) return
  return /^\[![^\]]+\][+-]?(?:[ \t]|$)/.exec(row.text.slice(offset))?.[0]
}
