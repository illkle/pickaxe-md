import type { InlineContext, MarkdownConfig } from "@lezer/markdown"

// In a rendered cell, a longer unmatched run can end with a shorter
// opener. Index matching closing runs once instead of rescanning the
// rest of the cell for each backtick. Active cells use the note grammar.
const codePairs = new WeakMap<InlineContext, Map<number, { from: number, to: number }>>()
function codePair(cx: InlineContext, pos: number) {
  let pairs = codePairs.get(cx)
  if (!pairs) {
    codePairs.set(cx, pairs = new Map())
    const next = new Map<number, { from: number, to: number }>()
    for (const run of Array.from(cx.text.matchAll(/`+/g)).reverse()) {
      const width = run[0].length, from = cx.offset + run.index, to = from + width
      for (let size = 1; size <= width; size++) {
        const close = next.get(size)
        if (close) pairs.set(to - size, close)
      }
      next.set(width, { from, to })
    }
  }
  return pairs.get(pos)
}

interface Style {
  name: "StrongEmphasis" | "Emphasis" | "Highlight" | "Strikethrough"
  width: 1 | 2
  close: number
}

const pairs = new WeakMap<InlineContext, Map<number, Style>>()

// Static Markdown closes the first matching style, then parses its
// contents. An inner pair of the same kind can therefore interrupt the
// outer style. Work backwards to find the next legal closer for each
// opener, including suffixes of runs like *** and adjacent pairs.
function delimiters(cx: InlineContext) {
  const found = new Map<number, Style>(), next = new Map<string, number>()
  let wordBoundary = cx.end
  // Backslashes protect emphasis delimiters. A mark/strike closer is
  // recognized even when the last character of the body is a backslash.
  const runs = cx.text.matchAll(/\\(?![=~])[\s\S]|\*+|_+|~+|=+/g)
  for (const token of Array.from(runs).reverse()) {
    const mark = token[0][0]
    if (mark === "\\") continue
    const start = token.index + cx.offset, length = token[0].length, end = start + length
    const double = mark + mark
    const pair = next.get(double)
    if (mark === "~" || mark === "=") {
      // Strike and highlight can touch punctuation but not the space on
      // the inside of a delimiter. A run of four equals signs is literal.
      if (length < 2) continue
      for (let pos = start; pos <= end - 2; pos++) {
        const empty = end - pos >= 4
        if (empty && mark === "=" || /\s/.test(cx.slice(pos + 2, pos + 3))) continue
        const close = empty ? pos + 2 : pair
        if (close != null) found.set(pos, { name: mark === "=" ? "Highlight" : "Strikethrough", width: 2, close })
      }
      const close = start + Number(start > cx.offset && /\s/.test(cx.slice(start - 1, start)))
      if (close + 2 <= end) next.set(double, close)
      continue
    }

    const single = next.get(mark)
    // A word-internal underscore can be part of the content only
    // after a non-blank character.
    const inner = Math.min(single ?? cx.end, mark === "_" ? wordBoundary : cx.end)
    for (let pos = start; pos < end; pos++) {
      const remaining = end - pos
      const close = remaining >= 4 ? end - 2 : pair
      if (remaining >= 2 && close != null && /\S/.test(cx.slice(pos + 2, close)))
        found.set(pos, { name: "StrongEmphasis", width: 2, close })
      else if (remaining % 2 && single != null && /\S/.test(cx.slice(pos + 1, inner)))
        found.set(pos, { name: "Emphasis", width: 1, close: single })
      // A matched opener consumes the rest of this run.
      if (found.has(pos)) break
    }
    if (length >= 2) next.set(double, end - 2)
    if (length === 1) {
      if (start > cx.offset && cx.char(start - 1) === mark.charCodeAt(0)) next.delete(mark)
      else if (mark === "_" && /[a-z\d]/i.test(cx.slice(end, end + 1))) wordBoundary = start
      else next.set(mark, start)
    } else if (length % 2) next.delete(mark)
  }
  pairs.set(cx, found)
  return found
}

// Parsing the contents starts a fresh inline context. Bound the depth
// for degenerate cells made entirely of asterisks or underscores.
let depth = 0
function children(cx: InlineContext, from: number, to: number) {
  if (depth >= 32) return []
  depth++
  try { return cx.parser.parseInline(cx.slice(from, to), from) }
  finally { depth-- }
}

export const renderedInline: MarkdownConfig = {
  remove: ["FormattingRuns", "LineLinks", "PrefixedHTML", "OpenCode", "Emphasis", "Strikethrough", "Highlight"],
  parseInline: [{
    name: "InlineCode",
    parse(cx, ch, pos) {
      if (ch !== 96) return -1
      const end = codePair(cx, pos)
      if (!end) return -1
      return cx.addElement(cx.elt("InlineCode", pos, end.to, [
        cx.elt("CodeMark", pos, pos + end.to - end.from), cx.elt("CodeMark", end.from, end.to),
      ]))
    },
  }, {
    name: "RenderedStyles", before: "Link",
    parse(cx, ch, pos) {
      if (ch !== 42 && ch !== 95 && ch !== 61 && ch !== 126) return -1
      const style = (pairs.get(cx) ?? delimiters(cx)).get(pos)
      if (!style) return -1
      const { name, width, close } = style, end = close + width
      const marker = name === "StrongEmphasis" ? "EmphasisMark" : name + "Mark"
      const inside = children(cx, pos + width, close)
      return cx.addElement(cx.elt(name, pos, end, [
        cx.elt(marker, pos, pos + width), ...inside, cx.elt(marker, close, end),
      ]))
    },
  }],
}
