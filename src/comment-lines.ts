import type { BlockContext, Element, Line } from "@lezer/markdown"

type Prefix = { name: string, from: number, marks: Element[] }

// A comment may cross a Markdown block boundary. Parse the line first
// so escaped openers and comment-like code or link text stay untouched.
function unfinished(cx: BlockContext, nodes: Element[], text: string, start: number) {
  const last = nodes.at(-1)
  return last && last.to === start + text.length && cx.parser.nodeSet.types[last.type].name === "Comment" &&
    text.indexOf("-->", last.from + 4 - start) < 0 ? last : undefined
}

export function commentLines(cx: BlockContext, line: Line, start: number, prefix?: Prefix) {
  const raw = line.text.slice(start - cx.lineStart)
  if (!raw.includes("<!--")) return false
  let nodes = cx.parser.parseInline(raw, start)
  const open = unfinished(cx, nodes, raw, start)
  // CommonMark extends a comment block to the end of the line.
  // Resume Markdown immediately after a closer followed by prose.
  if (!open && (prefix || !raw.startsWith("<!--") || !raw.slice(raw.indexOf("-->") + 3).trim())) return false

  let to = start + raw.length, from = prefix?.from ?? start
  let comment = open?.from
  let first: Element | undefined
  if (prefix && prefix.name !== "Task") {
    // Limit a heading or definition to its own line. Subsequent lines
    // are still comments but no longer have heading or footnote metrics.
    first = cx.elt(prefix.name, from, to, [...prefix.marks, ...nodes])
    nodes = []
    comment = from = to + 1
  } else if (open) nodes.pop()

  while (comment != null && cx.nextLine()) {
    to = cx.lineStart + line.text.length
    const close = line.text.indexOf("-->")
    if (close < 0) continue
    const end = cx.lineStart + close + 3
    nodes.push(cx.elt("Comment", comment, end))
    const tail = line.text.slice(close + 3), rest = cx.parser.parseInline(tail, end)
    comment = unfinished(cx, rest, tail, end)?.from
    if (comment != null) rest.pop()
    nodes.push(...rest)
  }
  if (comment != null && to > comment) nodes.push(cx.elt("Comment", comment, to))
  if (prefix?.name === "Task") nodes.unshift(...prefix.marks)
  if (to > from) {
    const body = cx.elt(prefix?.name === "Task" ? "Task" : "Paragraph", from, to, nodes)
    // Keep the opener and the continuation in one reusable block.
    // Editing a distant closer after a blank line must reparse both.
    cx.addElement(first ? cx.elt("CommentGroup", first.from, to, [first, body]) : body)
  } else if (first) cx.addElement(first)
  if (comment == null) cx.nextLine()
  return true
}
