import type { Line, Text } from "@codemirror/state"
import type { SyntaxNode, Tree } from "@lezer/common"
import { quoteStart } from "./line-context.js"

const depths = new WeakMap<Tree, Map<number, number>>()

// Lezer may keep a deeper blockquote open for lazy continuation lines,
// even after the writer typed fewer '>' markers. Follow the last explicit
// prefix. An indented block immediately after the quote keeps the rail on
// its first line, while a block starting in column zero ends it at once.
export function quoteDepth(doc: Text, tree: Tree, line: Line) {
  if (!line.text.trim()) return 0
  let cache = depths.get(tree)
  if (!cache) depths.set(tree, cache = new Map())
  const known = cache.get(line.number)
  if (known != null) return known
  let row = line, depth = 0
  for (;;) {
    let bound: SyntaxNode | undefined
    for (let n: SyntaxNode | null = tree.resolve(row.to, -1); n; n = n.parent) {
      // The HTML tokenizer owns continuation lines, including a literal
      // '>' that the enclosing Markdown parser recorded as a quote mark.
      if (n.name === "HTMLBlock" && n.from < row.from) {
        cache.set(line.number, 0)
        return 0
      }
      if (n.name === "Blockquote") bound = n
    }
    const prefix = /^[ \t>]+/.exec(row.text)?.[0]
    if (!bound) {
      if (row !== line) { cache.set(line.number, 0); return 0 }
      if (!prefix || row.number === 1) break
    } else {
      if (!quoteStart(doc, bound)) break
      if (prefix?.includes(">") &&
          tree.resolve(row.from + row.text.indexOf(">"), 1).name === "QuoteMark") {
        depth = prefix.split(">").length - 1
        break
      }
      if (row.from <= bound.from) break
    }
    const previous = !bound ? undefined : cache.get(row.number - 1)
    if (previous != null) { depth = previous; break }
    row = doc.line(row.number - 1)
    if (!row.text.trim()) break
  }
  for (let i = row.number; i <= line.number; i++) cache.set(i, depth)
  return depth
}
