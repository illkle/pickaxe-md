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
const fence = /^ {0,3}(?:`{3,}|~{3,})/
const itemOrHeading = /^ {0,3}(?:(?:[-+*]|\d+[.)])[ \t]|#{1,6}(?:[ \t]|$))/
const rule = /^ {0,3}([-*])(?:[ \t]*\1){2,}[ \t]*$/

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
    const comment = n.name === "Comment" && n.from <= row.from && (n.from < row.from || n.to > row.to)
    if (block || tag || comment)
      return { start: previous.start, depth: 0, next: previous.next }
    if (n.name === "FencedCode" && n.from <= row.from + 3 && n.from >= row.from)
      return n.from > row.from ? { start: previous.start, depth: previous.next, next: 0 } : none
  }
  // An unindented heading or item interrupts lazy prose. When its
  // marker is indented, the previous rail survives on the first line.
  if (fence.test(text) || itemOrHeading.test(text) && !rule.test(text)) {
    const first = tree.resolve(row.from, 1)
    if (first.name !== "Comment" || first.from >= row.from)
      return text.startsWith(" ") ? { start: previous.start, depth: previous.next, next: 0 } : none
  }
  return previous.depth === previous.next ? previous : { ...previous, depth: previous.next }
}

// Skip ordinary prose when the viewport starts far below the
// preceding quote. HTML can suppress the rail on one such line, but
// only a blank line or a structural prefix can change the next depth.
// Immutable Text subtrees keep this index valid across nearby edits.
const latest = new WeakMap<Text, number>()
function previousBoundary(doc: Text, through: number): number {
  const cached = latest.get(doc)
  if (cached != null && cached <= through) return cached
  let found = 0
  if (doc.children) {
    let end = doc.lines
    for (let i = doc.children.length - 1; i >= 0; i--) {
      const child = doc.children[i]
      end -= child.lines
      if (end >= through) continue
      const at = previousBoundary(child, Math.min(through - end, child.lines))
      if (at) { found = end + at; break }
    }
  } else {
    for (let i = through; i; i--) {
      const raw = doc.line(i).text
      if (!raw.trim() || /^[ \t]*>/.test(raw) || fence.test(raw) || itemOrHeading.test(raw)) { found = i; break }
    }
  }
  if (through === doc.lines) latest.set(doc, found)
  return found
}

// Cache neighboring lines for a single parse. A quote may continue
// past Lezer's Blockquote after a heading, fence, or HTML block.
export function quoteLine(doc: Text, tree: Tree, line: Line): QuoteLine {
  let index = contexts.get(tree)
  if (!index) contexts.set(tree, index = new Map())
  const known = index.get(line.number)
  if (known) return known
  const before = index.get(line.number - 1)
  if (before || line.number === 1) {
    const value = advance(doc, tree, line, before ?? none)
    index.set(line.number, value)
    return value
  }
  const pending = [line]
  let current = none, at = line.number
  while (at > 1) {
    at = previousBoundary(doc, at - 1)
    if (!at) break
    const cached = index.get(at)
    if (cached) { current = cached; break }
    const row = doc.line(at)
    if (!row.text.trim()) break
    // A real top-level heading or bullet cuts off all earlier quotes.
    // The same punctuation inside an HTML element is literal.
    if (!row.text.startsWith(" ") && itemOrHeading.test(row.text) && !rule.test(row.text)) {
      const first = tree.resolve(row.from, 1)
      if (first.name === "HeaderMark" || first.name === "ListMark") break
    }
    pending.push(row)
  }
  for (let i = pending.length - 1; i >= 0; i--) {
    const row = pending[i]
    if (row.number > at + 1 && !current.next) current = none
    current = advance(doc, tree, row, current)
    at = row.number
    index.set(at, current)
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
